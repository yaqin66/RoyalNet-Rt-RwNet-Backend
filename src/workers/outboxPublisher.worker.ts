/**
 * Outbox Publisher Worker (Fase 6)
 * ---------------------------------------------------------------------------
 * Menjamin pengiriman outbox_events ke BullMQ / Redis Queue:
 *  - Polling berkala dengan `FOR UPDATE SKIP LOCKED`.
 *  - Mendukung lease deadline & automatic lease reclaim bila proses mati mendadak.
 *  - Menggunakan `jobId = dedupe_key ?? event_id` agar terpublish tepat sekali
 *    tanpa duplikat (idempotent enqueue).
 *  - Exponential backoff & dead-letter state (`publish_state = 'failed'`).
 *  - Graceful shutdown via `stop()`.
 */
import type { Logger } from '../core/logger.js';
import type { Connectable, ReleasableClient } from '../core/database/transaction.js';
import { withTransaction } from '../core/database/transaction.js';
import { OutboxDao, type OutboxEventRow } from '../modules/network/dao/OutboxDao.js';
import { QUEUE_NAMES, type QueueProducer } from '../queues/contracts.js';

export interface OutboxPublisherConfig {
  readonly pollIntervalMs: number;
  readonly batchSize: number;
  readonly leaseDurationMs: number;
  readonly maxAttempts: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
}

export const DEFAULT_OUTBOX_CONFIG: OutboxPublisherConfig = {
  pollIntervalMs: 1000,
  batchSize: 50,
  leaseDurationMs: 60000,
  maxAttempts: 5,
  baseBackoffMs: 2000,
  maxBackoffMs: 300000,
};

export interface OutboxPublisherDeps {
  readonly pool: Connectable<ReleasableClient>;
  readonly queue: QueueProducer;
  readonly logger: Logger;
  readonly config?: Partial<OutboxPublisherConfig> | undefined;
  readonly clock?: { now(): Date } | undefined;
}

export interface PublishBatchResult {
  readonly claimed: number;
  readonly published: number;
  readonly retried: number;
  readonly deadLettered: number;
}

export class OutboxPublisher {
  private readonly config: OutboxPublisherConfig;
  private readonly clock: { now(): Date };
  private isRunning = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: OutboxPublisherDeps) {
    this.config = { ...DEFAULT_OUTBOX_CONFIG, ...(deps.config ?? {}) };
    this.clock = deps.clock ?? { now: () => new Date() };
  }

  async runOnce(customNow?: Date): Promise<PublishBatchResult> {
    const now = customNow ?? this.clock.now();
    let claimedEvents: OutboxEventRow[] = [];

    // 1. Klaim batch di dalam transaksi terisolasi
    await withTransaction(this.deps.pool, async (client) => {
      const dao = new OutboxDao(client);
      await dao.sweepExhaustedLeases(this.config.maxAttempts, now);
      claimedEvents = await dao.claimBatch({
        batchSize: this.config.batchSize,
        leaseDurationMs: this.config.leaseDurationMs,
        maxAttempts: this.config.maxAttempts,
        now,
      });
    });

    if (claimedEvents.length === 0) {
      return { claimed: 0, published: 0, retried: 0, deadLettered: 0 };
    }

    let published = 0;
    let retried = 0;
    let deadLettered = 0;

    // 2. Kirim masing-masing event ke queue dan update statusnya
    for (const event of claimedEvents) {
      const targetQueue = this.resolveQueueName(event);
      const jobId = event.dedupe_key || event.event_id;

      try {
        await this.deps.queue.add(
          targetQueue,
          event.event_type,
          {
            eventId: event.event_id,
            eventType: event.event_type,
            aggregateType: event.aggregate_type,
            aggregateId: event.aggregate_id.toString(),
            dedupeKey: event.dedupe_key,
            payload: event.payload_json,
          },
          { jobId },
        );

        await withTransaction(this.deps.pool, async (client) => {
          const dao = new OutboxDao(client);
          await dao.markPublished(event.id, now);
        });

        published += 1;
        this.deps.logger.debug({
          msg: 'outbox_event_published',
          event_id: event.event_id,
          event_type: event.event_type,
          queue: targetQueue,
          job_id: jobId,
        });
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        const nextAttempts = event.attempts;
        const backoffMs = Math.min(
          this.config.baseBackoffMs * Math.pow(2, Math.max(0, nextAttempts - 1)),
          this.config.maxBackoffMs,
        );
        const nextAvailableAt = new Date(now.getTime() + backoffMs);

        let finalState = 'pending';
        await withTransaction(this.deps.pool, async (client) => {
          const dao = new OutboxDao(client);
          finalState = await dao.markFailedOrRetry({
            id: event.id,
            attempts: nextAttempts,
            maxAttempts: this.config.maxAttempts,
            nextAvailableAt,
            errorMessage: errorMsg,
          });
        });

        if (finalState === 'failed') {
          deadLettered += 1;
          this.deps.logger.error({
            msg: 'outbox_event_dead_letter',
            event_id: event.event_id,
            event_type: event.event_type,
            attempts: nextAttempts,
            error: errorMsg,
          });
        } else {
          retried += 1;
          this.deps.logger.warn({
            msg: 'outbox_event_retry_scheduled',
            event_id: event.event_id,
            event_type: event.event_type,
            attempts: nextAttempts,
            next_available_at: nextAvailableAt.toISOString(),
            error: errorMsg,
          });
        }
      }
    }

    return { claimed: claimedEvents.length, published, retried, deadLettered };
  }

  private resolveQueueName(event: OutboxEventRow): string {
    if (event.queue_name && event.queue_name.trim() !== '') {
      return event.queue_name.trim();
    }
    if (event.event_type.startsWith('network.')) return QUEUE_NAMES.NETWORK;
    if (event.event_type.startsWith('notif.')) return QUEUE_NAMES.WHATSAPP;
    if (event.event_type.startsWith('olt.')) return QUEUE_NAMES.OLT_PROVISION;
    if (event.event_type.startsWith('billing.')) return QUEUE_NAMES.BILLING;
    if (event.event_type.startsWith('commission.')) return QUEUE_NAMES.COMMISSION;
    return QUEUE_NAMES.NETWORK;
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.deps.logger.info({ msg: 'outbox_publisher_started', config: this.config });

    const poll = async (): Promise<void> => {
      if (!this.isRunning) return;
      try {
        await this.runOnce();
      } catch (err) {
        this.deps.logger.error({
          msg: 'outbox_poll_error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
      if (this.isRunning) {
        this.timer = setTimeout(() => void poll(), this.config.pollIntervalMs);
      }
    };

    void poll();
  }

  async stop(): Promise<void> {
    if (!this.isRunning) return;
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.deps.logger.info({ msg: 'outbox_publisher_stopped' });
  }
}
