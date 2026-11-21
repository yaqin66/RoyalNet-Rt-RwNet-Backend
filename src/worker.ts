/**
 * Entrypoint Worker — Outbox Publisher & Network Worker (Fase 6)
 * ---------------------------------------------------------------------------
 * Menjalankan:
 *  - OutboxPublisher (`FOR UPDATE SKIP LOCKED`, lease/reclaim, retry+backoff)
 *  - NetworkWorker (serial per-router, rate limit, MikroTik Transport)
 *  - WhatsappWorker (GOWA REST API / FakeWhatsappGateway)
 *  - Graceful shutdown pada SIGINT / SIGTERM.
 */
import { describeEnv, loadEnv } from './config/env.js';
import { createPool } from './core/database/pool.js';
import { createLogger } from './core/logger.js';
import { FakeMikroTikTransport } from './integrations/mikrotik/FakeMikroTikTransport.js';
import { NodeMikroTikTransport } from './integrations/mikrotik/NodeMikroTikTransport.js';
import { FakeWhatsappGateway } from './integrations/whatsapp/FakeWhatsappGateway.js';
import { GowaWhatsappGateway } from './integrations/whatsapp/GoWhatsappGateway.js';
import { InMemoryQueueBroker, QUEUE_NAMES } from './queues/contracts.js';
import { RouterRateLimiter } from './queues/ratelimit.js';
import { NetworkWorker } from './workers/network.worker.js';
import { TrafficSnapshotWorker } from './workers/trafficSnapshot.worker.js';
import { IsolationWorker } from './workers/isolation.worker.js';
import { WhatsappWorker } from './workers/whatsapp.worker.js';
import { OutboxPublisher } from './workers/outboxPublisher.worker.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });

  logger.info({
    msg: 'worker_starting',
    config: describeEnv(env),
  });

  const { pool, close } = createPool({ env, logger });

  // Pastikan hanya SATU worker aktif per database. Dua worker paralel memakai
  // queue in-memory masing-masing sehingga event yang dipublish ke salah satu
  // proses tidak pernah diproses proses lain (gejala: outbox 'published' tetapi
  // network_action_jobs tidak bertambah).
  const WORKER_LOCK_KEY = 918_273_645;
  const lockRes = await pool.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS locked',
    [WORKER_LOCK_KEY],
  );
  if (!lockRes.rows[0]?.locked) {
    logger.error({
      msg: 'worker_already_running',
      hint: 'Hentikan proses worker lain (npm run worker) sebelum menjalankan yang baru.',
    });
    await close().catch(() => undefined);
    process.exit(1);
  }

  const queueBroker = new InMemoryQueueBroker();
  const transport =
    process.env['USE_FAKE_MIKROTIK'] === 'true'
      ? new FakeMikroTikTransport()
      : new NodeMikroTikTransport({ pool, logger });
  const limiter = new RouterRateLimiter();

  const networkWorker = new NetworkWorker({
    pool,
    transport,
    limiter,
    logger,
  });

  const whatsappGateway: any =
    process.env['USE_FAKE_WHATSAPP'] === 'true'
      ? new FakeWhatsappGateway()
      : new GowaWhatsappGateway({
          baseUrl: process.env['GOWA_BASE_URL'] ?? 'http://127.0.0.1:3005',
          basicAuthUser: process.env['GOWA_BASIC_USER'] ?? 'royalnet',
          basicAuthPass: process.env['GOWA_BASIC_PASS'] ?? 'royalnet123',
          logger,
        });

  const whatsappWorker = new WhatsappWorker({
    pool,
    gateway: whatsappGateway,
    logger,
  });

  queueBroker.registerWorker(QUEUE_NAMES.NETWORK, async (job) => {
    await networkWorker.processJob(job);
  });
  queueBroker.registerWorker(QUEUE_NAMES.WHATSAPP, async (job) => {
    await whatsappWorker.processJob(job);
  });

  const publisher = new OutboxPublisher({
    pool,
    queue: queueBroker,
    logger,
  });

  publisher.start();

  // Pengisi tabel traffic_snapshots (dashboard membaca DB, bukan MikroTik).
  // Dapat dimatikan dengan TRAFFIC_SNAPSHOT_ENABLED=false (mis. saat dev offline).
  const trafficSnapshotWorker = new TrafficSnapshotWorker({
    pool,
    transport,
    logger,
    intervalMs: Number(process.env['TRAFFIC_SNAPSHOT_INTERVAL_MS'] ?? 60_000),
    retentionHours: Number(process.env['TRAFFIC_SNAPSHOT_RETENTION_HOURS'] ?? 168),
  });
  if (process.env['TRAFFIC_SNAPSHOT_ENABLED'] !== 'false') {
    trafficSnapshotWorker.start();
  }

  // Auto-Isolation Worker (isolir otomatis jika masa tenggang lewat 1 hari).
  const isolationWorker = new IsolationWorker({
    pool,
    logger,
    graceDays: Number(process.env['AUTO_ISOLATION_GRACE_DAYS'] ?? env.PORTAL_GRACE_DAYS ?? 1),
    intervalMs: Number(process.env['AUTO_ISOLATION_INTERVAL_MS'] ?? 60_000),
    batchLimit: Number(process.env['AUTO_ISOLATION_BATCH_LIMIT'] ?? 20),
  });
  if (process.env['AUTO_ISOLATION_ENABLED'] !== 'false') {
    isolationWorker.start();
  }

  // Loop konsumsi in-memory queue (saat berjalan tanpa Redis eksternal)
  const drainTimer = setInterval(() => {
    void queueBroker.drainQueue(QUEUE_NAMES.NETWORK).catch((err) => {
      logger.error({
        msg: 'network_drain_error',
        error: err instanceof Error ? err.message : String(err),
      });
    });
    void queueBroker.drainQueue(QUEUE_NAMES.WHATSAPP).catch((err) => {
      logger.error({
        msg: 'whatsapp_drain_error',
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, 500);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ msg: 'worker_shutdown_started', signal });

    clearInterval(drainTimer);
    await isolationWorker.stop();
    await trafficSnapshotWorker.stop();
    await publisher.stop();
    await close();
    logger.info({ msg: 'worker_shutdown_complete' });
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();