/**
 * Queue Contracts & Typed Job Definitions (Fase 6)
 * ---------------------------------------------------------------------------
 * Sesuai docs/queueing-architecture.md:
 *  - Semua mutasi ke RouterOS / OLT / WhatsApp wajib melewati outbox -> queue.
 *  - `jobId` deterministik (`dedupe_key` atau `event_id`) mencegah job ganda
 *    walaupun publisher crash setelah enqueue sebelum markPublished.
 */

export const QUEUE_NAMES = {
  NETWORK: 'network',
  OLT_POLL: 'olt-poll',
  OLT_PROVISION: 'olt-provision',
  WHATSAPP: 'whatsapp',
  BILLING: 'billing',
  COMMISSION: 'commission',
  OUTBOX: 'outbox',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export type NetworkActionType =
  | 'isolate'
  | 'unisolate'
  | 'provision'
  | 'deprovision'
  | 'mac_bind'
  | 'profile_change'
  | 'speed_boost'
  | 'speed_boost_revert'
  | 'fup_throttle'
  | 'fup_revert'
  | 'ont_provision'
  | 'kick_session'
  | 'health_check';

export interface NetworkJobPayload {
  readonly eventId: string;
  readonly eventType: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly dedupeKey: string | null;
  readonly payload: Record<string, unknown>;
}

export interface EnqueueOptions {
  /** Kunci deduplikasi BullMQ; job dengan jobId sama yang belum dihapus tidak digandakan. */
  readonly jobId: string;
  readonly delayMs?: number | undefined;
  readonly priority?: number | undefined;
}

export interface QueuedJobRecord<TPayload = Record<string, unknown>> {
  readonly jobId: string;
  readonly queueName: string;
  readonly eventName: string;
  readonly data: TPayload;
  readonly enqueuedAt: Date;
}

/**
 * Abstraksi producer antrean (BullMQ Queue adapter / Fake Queue untuk test).
 */
export interface QueueProducer {
  add(
    queueName: string,
    eventName: string,
    data: Record<string, unknown>,
    options: EnqueueOptions,
  ): Promise<{ jobId: string; deduplicated: boolean }>;
}

export type JobHandler = (job: QueuedJobRecord) => Promise<void>;

/**
 * Batas percobaan ulang job in-memory sebelum dibuang (mirip `attempts` BullMQ).
 * Mencegah job yang selalu gagal berputar tanpa henti pada setiap drain.
 */
export const DEFAULT_IN_MEMORY_MAX_ATTEMPTS = 3;

interface InMemoryJobEntry {
  readonly record: QueuedJobRecord;
  attempts: number;
}

/**
 * Broker antrean in-memory yang meniru perilaku deduplikasi `jobId` BullMQ
 * serta mendukung simulasi kegagalan koneksi Redis (Redis down/up) untuk
 * pengujian deterministik tanpa server Redis eksternal.
 *
 * Semantik konsumsi (penting):
 *  - Job DIKLAIM (dihapus dari antrean) sebelum handler dijalankan, seperti
 *    `Worker` BullMQ. Job yang gagal tidak lagi memblokir job di belakangnya.
 *  - Handler yang melempar error dicatat lalu job dikembalikan ke antrean
 *    selama `attempts < maxAttempts`; setelah itu dibuang (dead-letter lokal).
 *  - `drainQueue()` tidak pernah melempar error milik handler.
 */
export class InMemoryQueueBroker implements QueueProducer {
  private connected = true;
  private readonly jobsByQueue = new Map<string, Map<string, InMemoryJobEntry>>();
  private readonly handlers = new Map<string, JobHandler>();
  private readonly failureCounts = new Map<string, number>();
  private enqueueCount = 0;

  constructor(private readonly maxAttempts: number = DEFAULT_IN_MEMORY_MAX_ATTEMPTS) {}

  setConnected(state: boolean): void {
    this.connected = state;
  }

  isConnected(): boolean {
    return this.connected;
  }

  registerWorker(queueName: string, handler: JobHandler): void {
    this.handlers.set(queueName, handler);
  }

  async add(
    queueName: string,
    eventName: string,
    data: Record<string, unknown>,
    options: EnqueueOptions,
  ): Promise<{ jobId: string; deduplicated: boolean }> {
    if (!this.connected) {
      throw new Error('ECONNREFUSED: Redis queue connection unavailable');
    }

    let queueMap = this.jobsByQueue.get(queueName);
    if (!queueMap) {
      queueMap = new Map();
      this.jobsByQueue.set(queueName, queueMap);
    }

    this.enqueueCount += 1;

    const existing = queueMap.get(options.jobId);
    if (existing) {
      return { jobId: existing.record.jobId, deduplicated: true };
    }

    const record: QueuedJobRecord = {
      jobId: options.jobId,
      queueName,
      eventName,
      data,
      enqueuedAt: new Date(),
    };
    queueMap.set(options.jobId, { record, attempts: 0 });
    return { jobId: record.jobId, deduplicated: false };
  }

  /** Ambil seluruh job yang ada di suatu queue (urutan masuk). */
  getJobs(queueName: string): QueuedJobRecord[] {
    const queueMap = this.jobsByQueue.get(queueName);
    return queueMap ? Array.from(queueMap.values()).map((entry) => entry.record) : [];
  }

  /** Jumlah job yang menunggu di suatu queue. */
  getJobCount(queueName: string): number {
    return this.jobsByQueue.get(queueName)?.size ?? 0;
  }

  /** Total kegagalan handler per `jobId` (observability / test). */
  getFailureCount(jobId: string): number {
    return this.failureCounts.get(jobId) ?? 0;
  }

  /** Total panggilan `add()` yang berhasil melewati koneksi. */
  getTotalAddCalls(): number {
    return this.enqueueCount;
  }

  /**
   * Jalankan semua job di `queueName` menggunakan worker yang terdaftar.
   *
   * Setiap job diklaim (dilepas dari antrean) sebelum handler dipanggil agar
   * satu job yang gagal tidak memblokir job lain. Job yang gagal dikembalikan
   * ke antrean sampai `maxAttempts`, setelah itu dibuang.
   *
   * @returns jumlah job yang dicoba pada pemanggilan ini.
   */
  async drainQueue(queueName: string): Promise<number> {
    const handler = this.handlers.get(queueName);
    if (!handler) return 0;

    const queueMap = this.jobsByQueue.get(queueName);
    if (!queueMap || queueMap.size === 0) return 0;

    // Snapshot dulu: job baru yang masuk selama drain diproses pada drain berikutnya.
    const jobIds = Array.from(queueMap.keys());
    let processed = 0;

    for (const jobId of jobIds) {
      const entry = queueMap.get(jobId);
      if (!entry) continue;

      // Klaim: lepas dari antrean sebelum eksekusi (semantik BullMQ).
      queueMap.delete(jobId);
      processed += 1;

      try {
        await handler(entry.record);
        this.failureCounts.delete(jobId);
      } catch {
        const attempts = entry.attempts + 1;
        this.failureCounts.set(jobId, attempts);
        if (attempts < this.maxAttempts) {
          // Requeue hanya bila belum ada job lain dengan jobId yang sama.
          if (!queueMap.has(jobId)) {
            queueMap.set(jobId, { record: entry.record, attempts });
          }
        }
      }
    }

    return processed;
  }
}
