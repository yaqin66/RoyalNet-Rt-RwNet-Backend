/**
 * Router Rate Limiter (Anti-Spike CPU CCR2004)
 * ---------------------------------------------------------------------------
 * Sesuai docs/queueing-architecture.md §3:
 *  - Menjaga jeda minimum antar operasi tulis (`minWriteIntervalMs`) per router.
 *  - Menambahkan jeda penalti ekstra bila `lastCpuLoadPct > 70`.
 *  - Menyediakan lock serial per router (`maxConcurrentJobs = 1`).
 */

export interface RouterRateConfig {
  readonly kode: string;
  readonly rateLimitPerSec: number;
  readonly maxConcurrentJobs: number;
  readonly minWriteIntervalMs: number;
  readonly lastCpuLoadPct: number | null;
}

export interface ClockAndSleeper {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const defaultClock: ClockAndSleeper = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export class RouterRateLimiter {
  private readonly lastWriteAt = new Map<string, number>();
  private readonly activeCountByRouter = new Map<string, number>();
  private readonly peakConcurrencyByRouter = new Map<string, number>();
  private readonly waitQueuesByRouter = new Map<string, Array<() => void>>();
  private readonly totalSleptByRouter = new Map<string, number>();

  constructor(private readonly clock: ClockAndSleeper = defaultClock) {}

  /**
   * Tunggu slot tulis berikutnya untuk router terkait.
   * Mengembalikan jumlah milidetik penundaan yang diterapkan.
   */
  async waitForRouterSlot(router: RouterRateConfig): Promise<number> {
    let delayedMs = 0;
    const minInterval = Math.max(
      router.minWriteIntervalMs,
      router.rateLimitPerSec > 0 ? Math.floor(1000 / router.rateLimitPerSec) : 0,
    );

    const last = this.lastWriteAt.get(router.kode);
    const currentNow = this.clock.now();
    if (last !== undefined) {
      const wait = last + minInterval - currentNow;
      if (wait > 0) {
        await this.clock.sleep(wait);
        delayedMs += wait;
      }
    }

    if ((router.lastCpuLoadPct ?? 0) > 70) {
      const cpuPenaltyMs = 2000;
      await this.clock.sleep(cpuPenaltyMs);
      delayedMs += cpuPenaltyMs;
    }

    this.lastWriteAt.set(router.kode, this.clock.now());
    this.totalSleptByRouter.set(
      router.kode,
      (this.totalSleptByRouter.get(router.kode) ?? 0) + delayedMs,
    );
    return delayedMs;
  }

  /**
   * Batasi eksekusi paralel ke satu router agar selalu <= `maxConcurrentJobs`
   * (default 1 dari `network_routers.max_concurrent_jobs`).
   */
  async withRouterConcurrency<T>(
    routerKode: string,
    maxConcurrentJobs: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const cap = Math.max(1, maxConcurrentJobs);
    const current = this.activeCountByRouter.get(routerKode) ?? 0;

    if (current >= cap) {
      await new Promise<void>((resolve) => {
        let queue = this.waitQueuesByRouter.get(routerKode);
        if (!queue) {
          queue = [];
          this.waitQueuesByRouter.set(routerKode, queue);
        }
        queue.push(resolve);
      });
    }

    const nextActive = (this.activeCountByRouter.get(routerKode) ?? 0) + 1;
    this.activeCountByRouter.set(routerKode, nextActive);
    const prevPeak = this.peakConcurrencyByRouter.get(routerKode) ?? 0;
    if (nextActive > prevPeak) {
      this.peakConcurrencyByRouter.set(routerKode, nextActive);
    }

    try {
      return await fn();
    } finally {
      const remaining = (this.activeCountByRouter.get(routerKode) ?? 1) - 1;
      this.activeCountByRouter.set(routerKode, remaining);
      const queue = this.waitQueuesByRouter.get(routerKode);
      const nextWaiter = queue?.shift();
      if (nextWaiter) {
        nextWaiter();
      }
    }
  }

  /**
   * Jalankan `fn` secara serial per router (`concurrency per-router = 1`).
   */
  async withRouterLock<T>(routerKode: string, fn: () => Promise<T>): Promise<T> {
    return this.withRouterConcurrency(routerKode, 1, fn);
  }

  getPeakConcurrency(routerKode: string): number {
    return this.peakConcurrencyByRouter.get(routerKode) ?? 0;
  }

  getTotalSleptMs(routerKode: string): number {
    return this.totalSleptByRouter.get(routerKode) ?? 0;
  }
}
