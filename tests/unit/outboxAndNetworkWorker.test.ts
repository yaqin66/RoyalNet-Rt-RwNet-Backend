import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createLogger } from '../../src/core/logger.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import { FakeMikroTikTransport } from '../../src/integrations/mikrotik/FakeMikroTikTransport.js';
import type { OutboxEventRow, OutboxPublishState } from '../../src/modules/network/dao/OutboxDao.js';
import { InMemoryQueueBroker, QUEUE_NAMES } from '../../src/queues/contracts.js';
import { RouterRateLimiter } from '../../src/queues/ratelimit.js';
import { NetworkWorker } from '../../src/workers/network.worker.js';
import { OutboxPublisher } from '../../src/workers/outboxPublisher.worker.js';

function makeFakeOutboxPool(initialEvents: OutboxEventRow[]) {
  const store = new Map<bigint, OutboxEventRow>();
  for (const ev of initialEvents) {
    store.set(ev.id, { ...ev });
  }

  const pool: Connectable<ReleasableClient> = {
    async connect(): Promise<ReleasableClient> {
      return {
        async query<R extends object = Record<string, unknown>>(
          text: string,
          values: readonly unknown[] = [],
        ): Promise<{ rows: R[]; rowCount: number | null }> {
          if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
            return { rows: [], rowCount: 0 };
          }

          // sweepExhaustedLeases
          if (text.includes("SET publish_state = 'failed'") && text.includes("publish_state = 'processing'")) {
            const now = values[0] as Date;
            const maxAttempts = Number(values[1]);
            let count = 0;
            for (const [id, ev] of store.entries()) {
              if (
                ev.publish_state === 'processing' &&
                new Date(ev.available_at).getTime() <= now.getTime() &&
                ev.attempts >= maxAttempts
              ) {
                store.set(id, {
                  ...ev,
                  publish_state: 'failed',
                  last_error: ev.last_error ?? 'Lease expired after maximum publish attempts',
                });
                count += 1;
              }
            }
            return { rows: [], rowCount: count };
          }

          // claimBatch (FOR UPDATE SKIP LOCKED)
          if (text.includes('FOR UPDATE SKIP LOCKED') && text.includes('FROM outbox_events')) {
            const limit = Number(values[0]);
            const now = values[1] as Date;
            const leaseMs = Number(values[2]);
            const maxAttempts = Number(values[3]);

            const claimed: OutboxEventRow[] = [];
            for (const [id, ev] of store.entries()) {
              if (claimed.length >= limit) break;
              const isEligibleState =
                ev.publish_state === 'pending' || ev.publish_state === 'processing';
              const isAvailable = new Date(ev.available_at).getTime() <= now.getTime();
              if (isEligibleState && isAvailable && ev.attempts < maxAttempts) {
                const updated: OutboxEventRow = {
                  ...ev,
                  publish_state: 'processing',
                  attempts: ev.attempts + 1,
                  available_at: new Date(now.getTime() + leaseMs).toISOString(),
                };
                store.set(id, updated);
                claimed.push(updated);
              }
            }
            return { rows: claimed as unknown as R[], rowCount: claimed.length };
          }

          // markPublished
          if (text.includes("SET publish_state = 'published'")) {
            const id = BigInt(values[0] as bigint);
            const publishedAt = values[1] as Date;
            const ev = store.get(id);
            if (ev) {
              store.set(id, {
                ...ev,
                publish_state: 'published',
                published_at: publishedAt.toISOString(),
                last_error: null,
              });
            }
            return { rows: [], rowCount: 1 };
          }

          // markFailedOrRetry
          if (text.includes('SET publish_state = $2') && text.includes('last_error    = $4')) {
            const id = BigInt(values[0] as bigint);
            const nextState = values[1] as OutboxPublishState;
            const nextAvailableAt = values[2] as Date;
            const errMsg = values[3] as string;
            const ev = store.get(id);
            if (ev) {
              store.set(id, {
                ...ev,
                publish_state: nextState,
                available_at: nextAvailableAt.toISOString(),
                last_error: errMsg,
              });
            }
            return { rows: [], rowCount: 1 };
          }

          return { rows: [], rowCount: 0 };
        },
        release(): void {},
      };
    },
  };

  return { pool, store };
}

function makeSampleEvent(overrides?: Partial<OutboxEventRow>): OutboxEventRow {
  return {
    id: 1n,
    event_id: '11111111-2222-3333-4444-555555555555',
    aggregate_type: 'customer',
    aggregate_id: 201n,
    event_type: 'network.unisolate.requested',
    payload_json: { customerId: '201', invoiceId: '101', trigger: 'payment_webhook' },
    queue_name: 'network',
    dedupe_key: 'unisolate:201:INV-202611-0001',
    publish_state: 'pending',
    attempts: 0,
    available_at: '2026-11-11T00:00:00.000Z',
    published_at: null,
    last_error: null,
    created_at: '2026-11-11T00:00:00.000Z',
    ...overrides,
  };
}

describe('OutboxPublisher (Fase 6 — Redis down/up, crash before/after enqueue, dead-letter)', () => {
  const logger = createLogger({ level: 'fatal', sink: () => undefined });

  it('Redis mati -> event tetap pending (dengan backoff); Redis hidup -> terpublish tepat sekali tanpa duplikat', async () => {
    const t0 = new Date('2026-11-11T01:00:00.000Z');
    const { pool, store } = makeFakeOutboxPool([makeSampleEvent()]);
    const broker = new InMemoryQueueBroker();

    broker.setConnected(false);

    const publisher = new OutboxPublisher({
      pool,
      queue: broker,
      logger,
      config: { baseBackoffMs: 2000, maxAttempts: 5, leaseDurationMs: 30000 },
    });

    const firstAttempt = await publisher.runOnce(t0);
    assert.equal(firstAttempt.claimed, 1);
    assert.equal(firstAttempt.published, 0);
    assert.equal(firstAttempt.retried, 1);

    const afterFail = store.get(1n)!;
    assert.equal(afterFail.publish_state, 'pending', 'saat Redis mati event harus kembali pending');
    assert.equal(afterFail.attempts, 1);
    assert.ok(afterFail.last_error?.includes('ECONNREFUSED'));
    assert.equal(broker.getJobs(QUEUE_NAMES.NETWORK).length, 0);

    const earlyAttempt = await publisher.runOnce(new Date(t0.getTime() + 1000));
    assert.equal(earlyAttempt.claimed, 0);

    broker.setConnected(true);
    const secondAttempt = await publisher.runOnce(new Date(t0.getTime() + 3000));
    assert.equal(secondAttempt.claimed, 1);
    assert.equal(secondAttempt.published, 1);

    const afterSuccess = store.get(1n)!;
    assert.equal(afterSuccess.publish_state, 'published');
    assert.equal(broker.getJobs(QUEUE_NAMES.NETWORK).length, 1);

    const thirdAttempt = await publisher.runOnce(new Date(t0.getTime() + 5000));
    assert.equal(thirdAttempt.claimed, 0);
    assert.equal(broker.getJobs(QUEUE_NAMES.NETWORK).length, 1);
  });

  it('Crash SEBELUM enqueue (baris tertahan di processing) -> lease reclaim & publish sukses', async () => {
    const t0 = new Date('2026-11-11T01:00:00.000Z');
    const stuckEvent = makeSampleEvent({
      publish_state: 'processing',
      attempts: 1,
      available_at: t0.toISOString(),
    });
    const { pool, store } = makeFakeOutboxPool([stuckEvent]);
    const broker = new InMemoryQueueBroker();
    const publisher = new OutboxPublisher({
      pool,
      queue: broker,
      logger,
      config: { leaseDurationMs: 60000, maxAttempts: 5 },
    });

    const reclaimed = await publisher.runOnce(new Date(t0.getTime() + 100));
    assert.equal(reclaimed.claimed, 1);
    assert.equal(reclaimed.published, 1);
    assert.equal(store.get(1n)!.publish_state, 'published');
    assert.equal(store.get(1n)!.attempts, 2);
    assert.equal(broker.getJobs(QUEUE_NAMES.NETWORK).length, 1);
  });

  it('Crash SESUDAH enqueue namun sebelum markPublished -> reclaim mendeduplikasi jobId (tepat 1 job)', async () => {
    const t0 = new Date('2026-11-11T01:00:00.000Z');
    const ev = makeSampleEvent({
      publish_state: 'processing',
      attempts: 1,
      available_at: t0.toISOString(),
    });
    const { pool, store } = makeFakeOutboxPool([ev]);
    const broker = new InMemoryQueueBroker();

    await broker.add(
      QUEUE_NAMES.NETWORK,
      ev.event_type,
      { eventId: ev.event_id, payload: ev.payload_json },
      { jobId: ev.dedupe_key! },
    );
    assert.equal(broker.getJobs(QUEUE_NAMES.NETWORK).length, 1);

    const publisher = new OutboxPublisher({
      pool,
      queue: broker,
      logger,
      config: { leaseDurationMs: 60000, maxAttempts: 5 },
    });

    const res = await publisher.runOnce(new Date(t0.getTime() + 500));
    assert.equal(res.claimed, 1);
    assert.equal(res.published, 1);
    assert.equal(store.get(1n)!.publish_state, 'published');
    assert.equal(
      broker.getJobs(QUEUE_NAMES.NETWORK).length,
      1,
      'tidak boleh ada job ganda karena jobId=dedupe_key',
    );
  });

  it('Melampaui maxAttempts -> dipindahkan ke dead-letter (publish_state = failed)', async () => {
    const t0 = new Date('2026-11-11T01:00:00.000Z');
    const ev = makeSampleEvent({ attempts: 2 });
    const { pool, store } = makeFakeOutboxPool([ev]);
    const broker = new InMemoryQueueBroker();
    broker.setConnected(false);

    const publisher = new OutboxPublisher({
      pool,
      queue: broker,
      logger,
      config: { maxAttempts: 3 },
    });

    const res = await publisher.runOnce(t0);
    assert.equal(res.claimed, 1);
    assert.equal(res.deadLettered, 1);
    assert.equal(store.get(1n)!.publish_state, 'failed');
  });
});

function makeFakeNetworkDb() {
  let jobStatus = 'queued';
  let previousProfile: string | null = null;
  let attempts = 0;

  const pool: Connectable<ReleasableClient> = {
    async connect(): Promise<ReleasableClient> {
      return {
        async query<R extends object = Record<string, unknown>>(
          text: string,
          values: readonly unknown[] = [],
        ): Promise<{ rows: R[]; rowCount: number | null }> {
          if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
            return { rows: [], rowCount: 0 };
          }
          if (text.includes('FROM customers c') && text.includes('LEFT JOIN network_routers r')) {
            return {
              rows: [
                {
                  customer_id: 201n,
                  customer_code: 'CUST001',
                  pppoe_username: 'cust001@royalnet',
                  isolate_status: 'normal',
                  mikrotik_profile_name: 'FLOW-30',
                  router_id: 1n,
                  router_kode: 'bng_ccr2004',
                  rate_limit_per_sec: 5,
                  max_concurrent_jobs: 1,
                  min_write_interval_ms: 250,
                  last_cpu_load_pct: 80,
                },
              ] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('FROM network_action_jobs') && text.includes('WHERE idempotency_key = $1')) {
            if (attempts === 0) return { rows: [], rowCount: 0 };
            return {
              rows: [
                {
                  id: 9001n,
                  job_ref: 'NAJ-1',
                  action_type: 'unisolate',
                  customer_id: 201n,
                  network_router_id: 1n,
                  target_profile: 'FLOW-30',
                  previous_profile: previousProfile,
                  idempotency_key: String(values[0]),
                  action_status: jobStatus,
                  bull_job_id: 'job-1',
                  source: 'payment_webhook',
                  attempts,
                  max_attempts: 5,
                  error_code: null,
                  error_message: null,
                  scheduled_at: '2026-11-11T00:00:00Z',
                  started_at: '2026-11-11T00:00:00Z',
                  finished_at: null,
                  created_at: '2026-11-11T00:00:00Z',
                },
              ] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('INSERT INTO network_action_jobs')) {
            attempts = 1;
            jobStatus = 'running';
            return {
              rows: [
                {
                  id: 9001n,
                  job_ref: String(values[0]),
                  action_type: String(values[1]),
                  customer_id: 201n,
                  network_router_id: 1n,
                  target_profile: String(values[4]),
                  previous_profile: null,
                  idempotency_key: String(values[5]),
                  action_status: 'running',
                  bull_job_id: String(values[6]),
                  source: String(values[8]),
                  attempts: 1,
                  max_attempts: 5,
                  error_code: null,
                  error_message: null,
                  scheduled_at: '2026-11-11T00:00:00Z',
                  started_at: '2026-11-11T00:00:00Z',
                  finished_at: null,
                  created_at: '2026-11-11T00:00:00Z',
                },
              ] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes("SET action_status    = 'succeeded'")) {
            jobStatus = 'succeeded';
            previousProfile = (values[1] as string | null) ?? previousProfile;
            return { rows: [], rowCount: 1 };
          }
          if (text.includes("SET action_status    = 'skipped'")) {
            jobStatus = 'skipped';
            previousProfile = (values[2] as string | null) ?? previousProfile;
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
        release(): void {},
      };
    },
  };

  return { pool, getJobStatus: () => jobStatus };
}

describe('NetworkWorker + FakeMikroTikTransport + RouterRateLimiter (Fase 6)', () => {
  const logger = createLogger({ level: 'fatal', sink: () => undefined });

  it('un-isolate: baca state dulu (/ppp/secret/print), ubah profil ke FLOW-30, kick sesi, dan /quit di finally', async () => {
    const { pool, getJobStatus } = makeFakeNetworkDb();
    const transport = new FakeMikroTikTransport();
    transport.seedSecret('bng_ccr2004', {
      username: 'cust001@royalnet',
      profile: 'ISOLIR',
      disabled: false,
      callerIdMac: 'AA:BB:CC:DD:EE:01',
    });

    let simulatedTime = 1_000_000;
    const limiter = new RouterRateLimiter({
      now: () => simulatedTime,
      sleep: async (ms: number) => {
        simulatedTime += ms;
      },
    });

    const worker = new NetworkWorker({ pool, transport, limiter, logger });

    const result = await worker.processJob({
      jobId: 'unisolate:201:INV-202611-0001',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.unisolate.requested',
      data: { customerId: '201', trigger: 'payment_webhook' },
      enqueuedAt: new Date(),
    });

    assert.equal(result.status, 'succeeded');
    assert.equal(result.previousProfile, 'ISOLIR');
    assert.equal(result.targetProfile, 'FLOW-30');
    assert.equal(getJobStatus(), 'succeeded');
    assert.equal(transport.getSecretState('bng_ccr2004', 'cust001@royalnet')?.profile, 'FLOW-30');

    const stats = transport.getSessionStats();
    assert.equal(stats.openSessions, 0, 'tidak boleh ada sesi menggantung');
    assert.equal(stats.totalOpened, 1);
    assert.equal(stats.totalClosed, 1);

    const cmds = transport.getCommandLogs().map((c) => c.command);
    assert.deepEqual(cmds, [
      '/login',
      '/ppp/secret/print',
      '/ppp/secret/set',
      '/ppp/active/remove',
      '/quit',
    ]);

    assert.equal(limiter.getTotalSleptMs('bng_ccr2004'), 2000);

    const secondRun = await worker.processJob({
      jobId: 'unisolate:201:INV-202611-0001',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.unisolate.requested',
      data: { customerId: '201', trigger: 'payment_webhook' },
      enqueuedAt: new Date(),
    });
    assert.equal(secondRun.reason, 'already_terminal');
    assert.equal(transport.getSessionStats().totalOpened, 1, 'tidak boleh login ulang ke RouterOS');
  });
});
