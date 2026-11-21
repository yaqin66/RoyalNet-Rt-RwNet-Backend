/**
 * OutboxDao — Klaim, lease/reclaim, markPublished, dan retry/dead-letter
 * pada tabel `outbox_events`.
 * ---------------------------------------------------------------------------
 * Sesuai docs/roadmap.md Fase 6 & db/init.sql:
 *  - Klaim batch menggunakan `FOR UPDATE SKIP LOCKED`.
 *  - Saat diklaim, `publish_state = 'processing'`, `attempts = attempts + 1`,
 *    dan `available_at = $now + leaseDurationMs` (sebagai lease deadline).
 *  - Jika proses publisher crash saat `processing`, setelah `available_at`
 *    terlewati, baris tersebut otomatis memenuhi syarat klaim berikutnya
 *    (lease reclaim) selama `attempts < maxAttempts`.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export type OutboxPublishState = 'pending' | 'processing' | 'published' | 'failed' | 'skipped';

export interface OutboxEventRow {
  readonly id: bigint;
  readonly event_id: string;
  readonly aggregate_type: string;
  readonly aggregate_id: bigint;
  readonly event_type: string;
  readonly payload_json: Record<string, unknown>;
  readonly queue_name: string | null;
  readonly dedupe_key: string | null;
  readonly publish_state: OutboxPublishState;
  readonly attempts: number;
  readonly available_at: string;
  readonly published_at: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
}

export interface OutboxStateSummary {
  readonly pending: number;
  readonly processing: number;
  readonly published: number;
  readonly failed: number;
  readonly skipped: number;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

function normalizeOutboxRow(row: OutboxEventRow): OutboxEventRow {
  return {
    ...row,
    id: toBigInt(row.id),
    aggregate_id: toBigInt(row.aggregate_id),
    attempts: Number(row.attempts),
  };
}

export class OutboxDao {
  constructor(private readonly db: TxClient) {}

  async claimBatch(input: {
    batchSize: number;
    leaseDurationMs: number;
    maxAttempts: number;
    now: Date;
  }): Promise<OutboxEventRow[]> {
    const sql = `
      UPDATE outbox_events
         SET publish_state = 'processing',
             attempts      = attempts + 1,
             available_at  = $2::timestamptz + ($3::int * INTERVAL '1 millisecond')
       WHERE id IN (
         SELECT id
           FROM outbox_events
          WHERE publish_state IN ('pending', 'processing')
            AND available_at <= $2::timestamptz
            AND attempts < $4::smallint
          ORDER BY available_at ASC, id ASC
          LIMIT $1::int
          FOR UPDATE SKIP LOCKED
       )
      RETURNING id,
                event_id::text AS event_id,
                aggregate_type,
                aggregate_id,
                event_type,
                payload_json,
                queue_name,
                dedupe_key,
                publish_state,
                attempts,
                available_at::text AS available_at,
                published_at::text AS published_at,
                last_error,
                created_at::text AS created_at
    `;
    const { rows } = await this.db.query<OutboxEventRow>(sql, [
      input.batchSize,
      input.now,
      input.leaseDurationMs,
      input.maxAttempts,
    ]);
    return rows.map(normalizeOutboxRow);
  }

  async sweepExhaustedLeases(maxAttempts: number, now: Date): Promise<number> {
    const sql = `
      UPDATE outbox_events
         SET publish_state = 'failed',
             last_error    = COALESCE(last_error, 'Lease expired after maximum publish attempts')
       WHERE publish_state = 'processing'
         AND available_at <= $1::timestamptz
         AND attempts >= $2::smallint
    `;
    const { rowCount } = await this.db.query(sql, [now, maxAttempts]);
    return rowCount ?? 0;
  }

  async markPublished(id: bigint, publishedAt: Date): Promise<void> {
    const sql = `
      UPDATE outbox_events
         SET publish_state = 'published',
             published_at  = $2::timestamptz,
             last_error    = NULL
       WHERE id = $1
    `;
    await this.db.query(sql, [id, publishedAt]);
  }

  async markFailedOrRetry(input: {
    id: bigint;
    attempts: number;
    maxAttempts: number;
    nextAvailableAt: Date;
    errorMessage: string;
  }): Promise<OutboxPublishState> {
    const nextState: OutboxPublishState =
      input.attempts >= input.maxAttempts ? 'failed' : 'pending';
    const truncatedError = input.errorMessage.slice(0, 400);

    const sql = `
      UPDATE outbox_events
         SET publish_state = $2,
             available_at  = $3::timestamptz,
             last_error    = $4
       WHERE id = $1
    `;
    await this.db.query(sql, [input.id, nextState, input.nextAvailableAt, truncatedError]);
    return nextState;
  }

  async listEvents(filter: {
    state?: string | undefined;
    queueName?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<{ rows: OutboxEventRow[]; total: number; summary: OutboxStateSummary }> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.state && filter.state.trim() !== '') {
      values.push(filter.state.trim());
      conditions.push(`publish_state = $${values.length}`);
    }
    if (filter.queueName && filter.queueName.trim() !== '') {
      values.push(filter.queueName.trim());
      conditions.push(`queue_name = $${values.length}`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: countRows } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM outbox_events ${where}`,
      values,
    );
    const total = countRows[0]?.total ?? 0;

    const { rows: summaryRows } = await this.db.query<{
      publish_state: OutboxPublishState;
      cnt: number;
    }>(
      `SELECT publish_state, count(*)::int AS cnt
         FROM outbox_events
        GROUP BY publish_state`,
    );

    const summary: OutboxStateSummary = {
      pending: 0,
      processing: 0,
      published: 0,
      failed: 0,
      skipped: 0,
    };
    for (const r of summaryRows) {
      if (r.publish_state in summary) {
        (summary as unknown as Record<string, number>)[r.publish_state] = Number(r.cnt);
      }
    }

    values.push(filter.limit, filter.offset);
    const limitIdx = values.length - 1;
    const offsetIdx = values.length;

    const { rows } = await this.db.query<OutboxEventRow>(
      `SELECT id,
              event_id::text AS event_id,
              aggregate_type,
              aggregate_id,
              event_type,
              payload_json,
              queue_name,
              dedupe_key,
              publish_state,
              attempts,
              available_at::text AS available_at,
              published_at::text AS published_at,
              last_error,
              created_at::text AS created_at
         FROM outbox_events
         ${where}
        ORDER BY id DESC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      values,
    );

    return { rows: rows.map(normalizeOutboxRow), total, summary };
  }
}
