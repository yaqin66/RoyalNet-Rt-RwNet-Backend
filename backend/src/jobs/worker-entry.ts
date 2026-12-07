/**
 * Standalone worker entry point.
 *
 * Run with:  npm run worker
 * Keeps the MikroTik BullMQ worker in its own process so API and router
 * communication scale independently.
 */
import { startMikrotikWorker } from './workers/mikrotik.worker';
import { startMikrotikReconciler } from './queues/mikrotikReconciler';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';

const worker = startMikrotikWorker(Number(process.env.MIKROTIK_WORKER_CONCURRENCY ?? 3));

// Re-enqueue jobs whose HTTP request happened while Redis was unreachable.
// Lives here (not in the API) so it only ever runs when Redis is healthy.
const stopReconciler = startMikrotikReconciler();

// eslint-disable-next-line no-console
console.log('🛠️  MikroTik worker started, waiting for jobs...');

async function shutdown(signal: string): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(`\n[mikrotik-worker] ${signal} received, shutting down...`);
  stopReconciler();
  await worker.close();
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[mikrotik-worker] unhandled rejection:', reason);
});
