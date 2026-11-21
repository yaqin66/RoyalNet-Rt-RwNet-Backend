import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createLogger } from '../../src/core/logger.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import { FakeMikroTikTransport } from '../../src/integrations/mikrotik/FakeMikroTikTransport.js';
import { QUEUE_NAMES } from '../../src/queues/contracts.js';
import { RouterRateLimiter } from '../../src/queues/ratelimit.js';
import { NetworkWorker } from '../../src/workers/network.worker.js';

function makeFase7FakeDb(options?: {
  routerActive?: boolean;
  maxConcurrentJobs?: number;
  reconcileCustomers?: Array<{
    customer_id: bigint;
    customer_code: string;
    pppoe_username: string;
    isolate_status: string;
    expected_profile: string;
  }>;
}) {
  const routerActive = options?.routerActive ?? true;
  const maxConcurrent = options?.maxConcurrentJobs ?? 1;
  const outboxInserted: Array<{ eventType: string; dedupeKey: string }> = [];
  let routerHealth: { cpu: number; status: string; version: string } | null = null;
  let macLockedCustomerId: bigint | null = null;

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
          if (text.includes('FROM network_routers') && text.includes('WHERE id = $1')) {
            return {
              rows: [{
                id: 1n,
                kode: 'ccr2004_core',
                nama: 'Core CCR2004',
                router_role: 'core',
                host: '10.0.0.1',
                api_port: 8728,
                api_ssl_port: 8729,
                use_tls: true,
                api_username: 'api-bot',
                api_password_ref: 'MIKROTIK_CORE_PASSWORD',
                model: 'CCR2004',
                ros_version: '7.15',
                rate_limit_per_sec: 10,
                max_concurrent_jobs: maxConcurrent,
                min_write_interval_ms: 0,
                is_master: true,
                is_active: routerActive,
                last_seen_at: null,
                last_cpu_load_pct: 20,
                health_status: 'healthy',
              }] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('UPDATE network_routers') && text.includes('SET last_cpu_load_pct')) {
            routerHealth = { cpu: Number(values[1]), version: String(values[2]), status: String(values[4]) };
            return { rows: [], rowCount: 1 };
          }
          if (text.includes('FROM customers c') && text.includes('WHERE c.network_router_id = $1')) {
            const list = options?.reconcileCustomers ?? [];
            return { rows: list as unknown as R[], rowCount: list.length };
          }
          if (text.includes('INSERT INTO outbox_events')) {
            outboxInserted.push({ eventType: String(values[1]), dedupeKey: String(values[2]) });
            return { rows: [], rowCount: 1 };
          }
          if (text.includes('FROM customers c') && text.includes('LEFT JOIN network_routers r')) {
            const cId = BigInt(values[0] as bigint);
            return {
              rows: [{
                customer_id: cId,
                customer_code: `CUST${cId}`,
                pppoe_username: `cust${cId}@royalnet`,
                isolate_status: 'normal',
                mikrotik_profile_name: 'PLAN-50M',
                router_id: 1n,
                router_kode: 'ccr2004_core',
                router_is_active: routerActive,
                rate_limit_per_sec: 50,
                max_concurrent_jobs: maxConcurrent,
                min_write_interval_ms: 0,
                last_cpu_load_pct: 15,
              }] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('FROM network_action_jobs') && text.includes('WHERE idempotency_key = $1')) {
            return { rows: [], rowCount: 0 };
          }
          if (text.includes('INSERT INTO network_action_jobs')) {
            return {
              rows: [{
                id: 8001n,
                job_ref: String(values[0]),
                action_type: String(values[1]),
                customer_id: BigInt(values[2] as bigint),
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
              }] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('SET mac_locked_at')) {
            macLockedCustomerId = BigInt(values[0] as bigint);
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
        release(): void {},
      };
    },
  };

  return {
    pool,
    getRouterHealth: () => routerHealth,
    getOutboxInserted: () => outboxInserted,
    getMacLockedCustomerId: () => macLockedCustomerId,
  };
}

describe('Fase 7 — RouterOS Sandbox & Network Automation', () => {
  const logger = createLogger({ level: 'fatal', sink: () => undefined });

  it('Capability probe read-only (/system/resource/print) menyimpan CPU load & health_status', async () => {
    const { pool, getRouterHealth } = makeFase7FakeDb();
    const transport = new FakeMikroTikTransport();
    transport.seedResource('ccr2004_core', {
      boardName: 'CCR2004-1G-12S+2XS',
      version: '7.16.1',
      cpuLoadPct: 35,
      uptime: '40d12:00:00',
    });
    const limiter = new RouterRateLimiter();
    const worker = new NetworkWorker({ pool, transport, limiter, logger });

    const res = await worker.processJob({
      jobId: 'probe:router:1',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.health_check.requested',
      data: { routerId: '1' },
      enqueuedAt: new Date(),
    });

    assert.equal(res.status, 'succeeded');
    assert.deepEqual(getRouterHealth(), { cpu: 35, version: '7.16.1', status: 'healthy' });
    assert.equal(transport.getSessionStats().openSessions, 0);
    assert.ok(transport.getCommandLogs().some((c) => c.command === '/system/resource/print'));
  });

  it('Aksi provision, isolate, dan mac_bind mengikuti pola baca-state-sebelum-tulis & 1 sesi per job', async () => {
    const { pool, getMacLockedCustomerId } = makeFase7FakeDb();
    const transport = new FakeMikroTikTransport();
    const limiter = new RouterRateLimiter();
    const worker = new NetworkWorker({ pool, transport, limiter, logger });

    const provRes = await worker.processJob({
      jobId: 'prov:301',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.provision.requested',
      data: { customerId: '301' },
      enqueuedAt: new Date(),
    });
    assert.equal(provRes.status, 'succeeded');
    assert.equal(transport.getSecretState('ccr2004_core', 'cust301@royalnet')?.profile, 'PLAN-50M');

    const macRes = await worker.processJob({
      jobId: 'mac:301',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.mac_bind.requested',
      data: { customerId: '301', macAddress: 'aa:bb:cc:11:22:33' },
      enqueuedAt: new Date(),
    });
    assert.equal(macRes.status, 'succeeded');
    assert.equal(
      transport.getSecretState('ccr2004_core', 'cust301@royalnet')?.callerIdMac,
      'AA:BB:CC:11:22:33',
    );
    assert.equal(getMacLockedCustomerId(), 301n);

    const isoRes = await worker.processJob({
      jobId: 'iso:301',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.isolate.requested',
      data: { customerId: '301' },
      enqueuedAt: new Date(),
    });
    assert.equal(isoRes.status, 'succeeded');
    assert.equal(transport.getSecretState('ccr2004_core', 'cust301@royalnet')?.profile, 'ISOLIR');
    assert.equal(transport.getSessionStats().openSessions, 0);
  });

  it('Kill Switch aktif (global maupun per-router) -> melewati job tanpa menyentuh RouterOS', async () => {
    const { pool } = makeFase7FakeDb({ routerActive: false });
    const transport = new FakeMikroTikTransport();
    const limiter = new RouterRateLimiter();
    const worker = new NetworkWorker({ pool, transport, limiter, logger });

    const res = await worker.processJob({
      jobId: 'iso:401',
      queueName: QUEUE_NAMES.NETWORK,
      eventName: 'network.isolate.requested',
      data: { customerId: '401' },
      enqueuedAt: new Date(),
    });

    assert.equal(res.status, 'skipped');
    assert.equal(res.reason, 'kill_switch_active');
    assert.equal(transport.getSessionStats().totalOpened, 0, 'tidak boleh membuka koneksi ke RouterOS');
  });

  it('Reconciler mendeteksi drift antara DB dan RouterOS lalu menjadwalkan koreksi ke outbox_events', async () => {
    const { pool, getOutboxInserted } = makeFase7FakeDb({
      reconcileCustomers: [
        {
          customer_id: 501n,
          customer_code: 'CUST501',
          pppoe_username: 'cust501@royalnet',
          isolate_status: 'pppoe_profile',
          expected_profile: 'ISOLIR',
        },
        {
          customer_id: 502n,
          customer_code: 'CUST502',
          pppoe_username: 'cust502@royalnet',
          isolate_status: 'normal',
          expected_profile: 'PLAN-50M',
        },
      ],
    });
    const transport = new FakeMikroTikTransport();
    transport.seedSecret('ccr2004_core', {
      username: 'cust501@royalnet',
      profile: 'PLAN-50M',
      disabled: false,
      callerIdMac: null,
    });
    const limiter = new RouterRateLimiter();
    const worker = new NetworkWorker({ pool, transport, limiter, logger });

    const rec = await worker.reconcileRouter(1n, new Date('2026-11-11T03:00:00Z'));
    assert.equal(rec.checkedCustomers, 2);
    assert.equal(rec.driftsFound, 2);
    assert.equal(getOutboxInserted().length, 2);
    assert.deepEqual(
      getOutboxInserted().map((e) => e.eventType),
      ['network.isolate.requested', 'network.provision.requested'],
    );
  });

  it('Concurrency per router <= max_concurrent_jobs walaupun dipanggil paralel (Promise.all)', async () => {
    const limiter = new RouterRateLimiter();
    const maxAllowed = 2;

    const tasks = Array.from({ length: 8 }, (_, idx) =>
      limiter.withRouterConcurrency('ccr2004_core', maxAllowed, async () => {
        await new Promise((r) => setTimeout(r, 15));
        return idx;
      }),
    );

    const results = await Promise.all(tasks);
    assert.equal(results.length, 8);
    assert.ok(
      limiter.getPeakConcurrency('ccr2004_core') <= maxAllowed,
      `Peak concurrency (${limiter.getPeakConcurrency('ccr2004_core')}) tidak boleh melebihi ${maxAllowed}`,
    );
    assert.equal(limiter.getPeakConcurrency('ccr2004_core'), 2);
  });
});
