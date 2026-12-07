import type { Server } from 'node:http';
import type { Worker } from 'bullmq';
import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './config/prisma';
import { redis } from './config/redis';
import { startIsolationCron, stopIsolationCron } from './jobs/cron/isolateOverdue';
import { startBillingCron, stopBillingCron } from './jobs/cron/generateMonthlyInvoices';
import { startMikrotikWorker } from './jobs/workers/mikrotik.worker';
import type { MikrotikJobData } from './jobs/queues/mikrotik.queue';

/**
 * Wrap `app.listen()` in a promise so a failed bind can be handled *before*
 * any worker or cron is created.
 */
function listen(app: ReturnType<typeof createApp>): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(env.PORT);

    function cleanup(): void {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
    }

    function onListening(): void {
      cleanup();
      resolve(server);
    }

    function onError(err: NodeJS.ErrnoException): void {
      cleanup();
      reject(err);
    }

    server.once('listening', onListening);
    server.once('error', onError);
  });
}

/** Print actionable commands instead of a bare EADDRINUSE stack. */
function reportListenFailure(err: NodeJS.ErrnoException): void {
  // eslint-disable-next-line no-console
  console.error(`\n❌ Port ${env.PORT} tidak bisa dipakai (${err.code ?? 'ERROR'}).`);

  if (err.code === 'EADDRINUSE') {
    // eslint-disable-next-line no-console
    console.error(`   Ada proses lain yang sudah listen di port ${env.PORT}.`);
    // eslint-disable-next-line no-console
    console.error('   Kemungkinan besar PM2 masih jalan (billing-api memakai port 5000).');
    // eslint-disable-next-line no-console
    console.error('\n   Hentikan PM2 dulu:');
    // eslint-disable-next-line no-console
    console.error('       npm run pm2:stop');
    // eslint-disable-next-line no-console
    console.error('\n   Lihat siapa yang memegang port:');
    // eslint-disable-next-line no-console
    console.error(`       Get-NetTCPConnection -LocalPort ${env.PORT} -State Listen |`);
    // eslint-disable-next-line no-console
    console.error('         Select-Object OwningProcess');
    // eslint-disable-next-line no-console
    console.error('\n   Atau jalankan dev di port lain tanpa mematikan PM2:');
    // eslint-disable-next-line no-console
    console.error('       npm run dev:alt          (port 5001)');
    // eslint-disable-next-line no-console
    console.error('');
    return;
  }

  // eslint-disable-next-line no-console
  console.error(err);
}

async function main(): Promise<void> {
  const app = createApp();

  // Bind first: everything below needs a working port to be worth starting.
  // If this throws (EADDRINUSE), `main().catch` reports it and exits 1 without
  // ever opening a Redis connection or registering a cron.
  const server = await listen(app);

  // In-process worker so single-node deployments work out of the box.
  // Set RUN_INLINE_WORKER=false when running the dedicated `npm run worker` process.
  const runInlineWorker = (process.env.RUN_INLINE_WORKER ?? 'true').toLowerCase() !== 'false';
  const worker: Worker<MikrotikJobData> | null = runInlineWorker ? startMikrotikWorker(3) : null;

  // Daily automatic isolation cron.
  startIsolationCron();

  // Monthly automatic billing cron.
  startBillingCron();

  // eslint-disable-next-line no-console
  console.log(`🚀 ISP Billing API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  // eslint-disable-next-line no-console
  console.log(`🔌 BullMQ worker inline: ${runInlineWorker ? 'enabled' : 'disabled'}`);

  // Idempotent: called from both the signal handler and the failure paths.
  const cleanup = async (): Promise<void> => {
    stopIsolationCron();
    stopBillingCron();
    server.close();
    if (worker) await worker.close();
    await prisma.$disconnect();
    redis.disconnect();
  };

  const shutdown = async (signal: string): Promise<void> => {
    // eslint-disable-next-line no-console
    console.log(`\n[server] ${signal} received, shutting down gracefully...`);
    await cleanup();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    // eslint-disable-next-line no-console
    console.error('[server] unhandled rejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    // eslint-disable-next-line no-console
    console.error('[server] uncaught exception:', err);
  });
}

main().catch(async (err: NodeJS.ErrnoException) => {
  reportListenFailure(err);
  // The listener never opened, but Prisma/Redis may have created lazy clients.
  await prisma.$disconnect().catch(() => undefined);
  redis.disconnect();
  process.exit(1);
});

