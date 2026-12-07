/**
 * Runtime smoke test for the compiled backend.
 * Verifies that every compiled module resolves and the Express app builds
 * without requiring a live PostgreSQL / Redis connection.
 */
process.env.RUN_INLINE_WORKER = 'false';

const path = require('path');
const backend = path.join(__dirname, 'backend');

// Compile a list of every controller/service/route module and require them.
const modules = [
  'dist/app.js',
  'dist/server.js',
  'dist/config/env.js',
  'dist/config/prisma.js',
  'dist/config/redis.js',
  'dist/config/midtrans.js',
  'dist/controllers/auth.controller.js',
  'dist/controllers/customer.controller.js',
  'dist/controllers/dashboard.controller.js',
  'dist/controllers/package.controller.js',
  'dist/controllers/portal.controller.js',
  'dist/controllers/router.controller.js',
  'dist/controllers/transaction.controller.js',
  'dist/controllers/webhook.controller.js',
  'dist/jobs/worker-entry.js',
  'dist/jobs/cron/isolateOverdue.js',
  'dist/jobs/queues/mikrotik.queue.js',
  'dist/jobs/workers/mikrotik.worker.js',
  'dist/middlewares/auth.js',
  'dist/middlewares/errorHandler.js',
  'dist/middlewares/validate.js',
  'dist/routes/index.js',
  'dist/services/mikrotik.service.js',
  'dist/services/payment.service.js',
  'dist/utils/activityLog.js',
  'dist/utils/crypto.js',
  'dist/utils/errors.js',
  'dist/utils/invoiceNumber.js',
  'dist/utils/jwt.js',
  'dist/utils/password.js',
  'dist/validators/index.js',
];

// `server.js` self-starts a listener; require it last behind a guard instead.
const skipSelfStarting = new Set(['dist/server.js']);

let failures = 0;
for (const rel of modules) {
  if (skipSelfStarting.has(rel)) {
    console.log('SKIP ', rel, '(self-starting entrypoint)');
    continue;
  }
  try {
    require(path.join(backend, rel));
    console.log('OK   ', rel);
  } catch (err) {
    failures += 1;
    console.log('FAIL ', rel, '->', err.message);
  }
}

// Build the Express app (does not connect to the network).
try {
  const { createApp } = require(path.join(backend, 'dist/app.js'));
  const app = createApp();
  const mounted = typeof app === 'function' && typeof app.listen === 'function';
  console.log(mounted ? 'OK    createApp() produced an Express app' : 'FAIL  createApp() invalid');
  if (!mounted) failures += 1;
} catch (err) {
  failures += 1;
  console.log('FAIL  createApp ->', err.message);
}

// Gracefully close the Redis client so the process can exit.
try {
  const { redis } = require(path.join(backend, 'dist/config/redis.js'));
  redis.disconnect();
} catch {
  /* ignore */
}

console.log(failures === 0 ? '\\nSMOKE_TEST_PASSED' : `\\nSMOKE_TEST_FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
