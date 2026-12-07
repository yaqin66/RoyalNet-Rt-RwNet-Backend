import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration for the ISP Billing backend.
 *
 * The suite is split in two:
 *  - `src/**\/*.test.ts`       unit tests for pure helpers (no I/O, no DB)
 *  - `tests/**\/*.test.ts`     integration tests that boot the Express app
 *
 * `setupFiles` loads `tests/setupEnv.ts` FIRST so that every module under test
 * sees a fully populated, valid `env` object. `src/config/env.ts` validates at
 * import time and calls `process.exit(1)` on failure — without this ordering a
 * single missing variable would kill the whole test run instead of one file.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setupEnv.ts'],
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    // Integration tests touch a shared Redis/Postgres; keep them serial.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 20_000,
    hookTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/server.ts', 'src/jobs/worker-entry.ts'],
      /**
       * Regression gates. Set just below the level reached today so an
       * accidental drop fails CI, while normal refactors have headroom.
       * Ratchet these up as coverage improves; never down.
       */
      thresholds: {
        statements: 40,
        branches: 85,
        functions: 55,
        lines: 40,
      },
    },
  },
});
