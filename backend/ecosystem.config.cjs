/**
 * PM2 process definitions — low-RAM production-style run.
 *
 * Why `instances: 1` and `exec_mode: 'fork'`:
 *   - This machine has ~16 GB RAM and only ~1.5 GB free while Chrome/VS Code are
 *     open. Cluster mode (`pm2 start -i max`) would spawn one V8 isolate per CPU
 *     core (12 here) at ~60 MB each — that alone is 700 MB+ for no benefit.
 *   - BullMQ connections are configured with `maxRetriesPerRequest: null`, which
 *     makes an in-process queue client unsafe to duplicate blindly. A single
 *     forked process per role keeps exactly one producer and one consumer.
 *
 * Why the worker is a SEPARATE process:
 *   `billing-api` sets RUN_INLINE_WORKER=false so `server.ts` does not start its
 *   own worker. Without that flag you would end up with two workers competing for
 *   the same queue, and a job could be executed twice against the router.
 *
 * `.env` is NOT injected here: `src/config/env.ts` calls `dotenv.config()` and
 * PM2 runs with `cwd` set to this folder, so `.env` is picked up as usual.
 */
module.exports = {
  apps: [
    {
      name: 'billing-api',
      script: 'dist/server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      // Restart if a leak pushes the heap past this (Prisma/BullMQ slowly drift).
      max_memory_restart: '300M',
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
        // The dedicated `billing-worker` process owns the queue instead.
        RUN_INLINE_WORKER: 'false',
      },
    },
    {
      name: 'billing-worker',
      script: 'dist/jobs/worker-entry.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '200M',
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
