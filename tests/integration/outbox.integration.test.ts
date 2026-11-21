import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Pool } from 'pg';

import { createLogger } from '../../src/core/logger.js';
import { FakeMikroTikTransport } from '../../src/integrations/mikrotik/FakeMikroTikTransport.js';
import { InMemoryQueueBroker, QUEUE_NAMES } from '../../src/queues/contracts.js';
import { RouterRateLimiter } from '../../src/queues/ratelimit.js';
import { NetworkWorker } from '../../src/workers/network.worker.js';
import { OutboxPublisher } from '../../src/workers/outboxPublisher.worker.js';

const DATABASE_URL = process.env['TEST_DATABASE_URL'];
const shouldSkip = DATABASE_URL === undefined || DATABASE_URL === '';

describe('OutboxPublisher + NetworkWorker integration (requires TEST_DATABASE_URL)', { skip: shouldSkip }, () => {
  let pool: Pool;
  let customerId: bigint;
  let routerId: bigint;
  const dedupeKey = 'it_unisolate:CUSTIT06:INV-IT-0006';

  before(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });

    await pool.query('DELETE FROM outbox_events WHERE dedupe_key = $1', [dedupeKey]);
    await pool.query('DELETE FROM network_action_jobs WHERE idempotency_key = $1', [dedupeKey]);
    await pool.query("DELETE FROM customers WHERE customer_code = 'CUSTIT06'");
    await pool.query("DELETE FROM network_routers WHERE kode = 'it_bng_06'");
    await pool.query("DELETE FROM service_plans WHERE kode = 'IT-PLAN-06'");

    const planRes = await pool.query<{ id: string }>(
      `INSERT INTO service_plans (kode, nama, service_type, speed_down_kbps, speed_up_kbps, mikrotik_profile_name, monthly_price_idr)
       VALUES ('IT-PLAN-06', 'IT Plan 50M', 'pppoe', 50000, 50000, 'PROFILE-50M', 350000)
       RETURNING id::text AS id`,
    );
    const planId = BigInt(planRes.rows[0]!.id);

    const routerRes = await pool.query<{ id: string }>(
      `INSERT INTO network_routers (kode, nama, router_role, host, api_username, api_password_ref, min_write_interval_ms)
       VALUES ('it_bng_06', 'IT BNG 06', 'bng', '10.99.0.1', 'api-bot', 'MIKROTIK_IT_PASS', 10)
       RETURNING id::text AS id`,
    );
    routerId = BigInt(routerRes.rows[0]!.id);

    const custRes = await pool.query<{ id: string }>(
      `INSERT INTO customers (customer_code, full_name, phone, pppoe_username, service_type, network_router_id, plan_id, plan_monthly_price_idr, customer_status, isolate_status)
       VALUES ('CUSTIT06', 'Pelanggan IT 06', '081277770006', 'custit06', 'pppoe', $1, $2, 350000, 'active', 'normal')
       RETURNING id::text AS id`,
      [routerId, planId],
    );
    customerId = BigInt(custRes.rows[0]!.id);
  });

  after(async () => {
    if (pool) {
      await pool.query('DELETE FROM outbox_events WHERE dedupe_key = $1', [dedupeKey]);
      await pool.query('DELETE FROM network_action_jobs WHERE idempotency_key = $1', [dedupeKey]);
      await pool.query("DELETE FROM customers WHERE customer_code = 'CUSTIT06'");
      await pool.query("DELETE FROM network_routers WHERE kode = 'it_bng_06'");
      await pool.query("DELETE FROM service_plans WHERE kode = 'IT-PLAN-06'");
      await pool.end();
    }
  });

  it('end-to-end: outbox_events (pending -> published) -> queue -> NetworkWorker -> network_action_jobs (succeeded)', async () => {
    const logger = createLogger({ level: 'fatal', sink: () => undefined });
    const broker = new InMemoryQueueBroker();
    const transport = new FakeMikroTikTransport();
    transport.seedSecret('it_bng_06', {
      username: 'custit06',
      profile: 'ISOLIR',
      disabled: false,
      callerIdMac: null,
    });

    const limiter = new RouterRateLimiter({
      now: () => Date.now(),
      sleep: async () => {},
    });

    const worker = new NetworkWorker({ pool, transport, limiter, logger });
    broker.registerWorker(QUEUE_NAMES.NETWORK, async (job) => {
      await worker.processJob(job);
    });

    await pool.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json, available_at)
       VALUES ('customer', $1, 'network.unisolate.requested', 'network', $2, $3::jsonb, now() - INTERVAL '10 seconds')`,
      [
        customerId,
        dedupeKey,
        JSON.stringify({ customerId: customerId.toString(), trigger: 'payment_webhook' }),
      ],
    );

    const publisher = new OutboxPublisher({ pool, queue: broker, logger });

    // 1. Simulasikan Redis mati dulu
    broker.setConnected(false);
    const r1 = await publisher.runOnce(new Date());
    assert.equal(r1.claimed, 1);
    assert.equal(r1.retried, 1);

    // 2. Redis hidup kembali; majukan waktu melewati backoff
    broker.setConnected(true);
    const future = new Date(Date.now() + 10_000);
    const r2 = await publisher.runOnce(future);
    assert.equal(r2.claimed, 1);
    assert.equal(r2.published, 1);

    // 3. Jalankan worker untuk menguras queue
    const drained = await broker.drainQueue(QUEUE_NAMES.NETWORK);
    assert.equal(drained, 1);

    // 4. Verifikasi state di PostgreSQL & FakeMikroTikTransport
    assert.equal(transport.getSecretState('it_bng_06', 'custit06')?.profile, 'PROFILE-50M');

    const jobRow = await pool.query<{ action_status: string; previous_profile: string }>(
      'SELECT action_status, previous_profile FROM network_action_jobs WHERE idempotency_key = $1',
      [dedupeKey],
    );
    assert.equal(jobRow.rows[0]?.action_status, 'succeeded');
    assert.equal(jobRow.rows[0]?.previous_profile, 'ISOLIR');
  });
});
