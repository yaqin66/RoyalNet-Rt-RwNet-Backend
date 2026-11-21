/**
 * IsolationWorker — Worker Otomatisasi Isolir Berdasarkan Masa Tenggang
 * ---------------------------------------------------------------------------
 * INVARIAN (.clinerules §3):
 *  - TIDAK PERNAH memanggil RouterOS langsung di worker ini.
 *  - Worker ini hanya: (1) evaluasi v_isolate_candidates per batch (LIMIT),
 *    (2) ubah state customer & catat isolation_suspensions di DB,
 *    (3) tulis outbox_events (network.isolate.requested) dalam SATU transaksi.
 *  - Eksekusi ke MikroTik dilakukan oleh network.worker via BullMQ / outbox.
 *  - Idempotensi: dedupe_key = `isolate:${customer_id}:${due_date}`.
 */
import type { Pool } from 'pg';

import { withTransaction } from '../core/database/transaction.js';
import type { Logger } from '../core/logger.js';

export interface IsolationWorkerOptions {
  readonly pool: Pool;
  readonly logger: Logger;
  /** Masa tenggang (hari). Default 1 (lewat 1 hari dari due_date langsung isolir). */
  readonly graceDays?: number;
  /** Interval evaluasi dalam ms (default 60_000). */
  readonly intervalMs?: number;
  /** Batas chunk per evaluasi (default 20, anti-massal tanpa chunk). */
  readonly batchLimit?: number;
  readonly now?: () => Date;
}

interface CandidateRow {
  customer_id: string;
  customer_code: string;
  network_router_id: string | null;
  pppoe_username: string | null;
  invoice_id: string | null;
  invoice_number: string;
  due_date: string;
  days_overdue: number;
}

export class IsolationWorker {
  private readonly pool: Pool;
  private readonly logger: Logger;
  private readonly graceDays: number;
  private readonly intervalMs: number;
  private readonly batchLimit: number;
  private readonly nowProvider: () => Date;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(options: IsolationWorkerOptions) {
    this.pool = options.pool;
    this.logger = options.logger;
    this.graceDays = options.graceDays ?? 1;
    this.intervalMs = options.intervalMs ?? 60_000;
    this.batchLimit = options.batchLimit ?? 20;
    this.nowProvider = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((err: unknown) => {
        this.logger.error({
          msg: 'isolation_worker_error',
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, this.intervalMs);
    this.logger.info({
      msg: 'isolation_worker_started',
      intervalMs: this.intervalMs,
      graceDays: this.graceDays,
      batchLimit: this.batchLimit,
    });
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({ msg: 'isolation_worker_stopped' });
  }

  /**
   * Menjalankan 1 siklus evaluasi kandidat isolir.
   * Publik agar dapat diuji secara terisolasi tanpa timer.
   */
  async runOnce(): Promise<{ examined: number; isolated: number }> {
    if (this.running) {
      return { examined: 0, isolated: 0 };
    }
    this.running = true;

    try {
      const { rows } = await this.pool.query<CandidateRow>(
        `SELECT customer_id::text,
                customer_code,
                network_router_id::text,
                pppoe_username,
                invoice_id::text,
                invoice_number,
                due_date::text,
                days_overdue::int
           FROM v_isolate_candidates
          WHERE days_overdue >= $1
          ORDER BY due_date ASC
          LIMIT $2`,
        [this.graceDays, this.batchLimit],
      );

      if (rows.length === 0) {
        return { examined: 0, isolated: 0 };
      }

      let isolatedCount = 0;
      const now = this.nowProvider();

      for (const candidate of rows) {
        const customerId = BigInt(candidate.customer_id);
        const invoiceId = candidate.invoice_id ? BigInt(candidate.invoice_id) : null;

        const isolated = await withTransaction(this.pool, async (client) => {
          const { rows: planRows } = await client.query<{ mikrotik_profile_name: string | null }>(
            `SELECT p.mikrotik_profile_name
               FROM customers c
               LEFT JOIN service_plans p ON p.id = c.plan_id
              WHERE c.id = $1
              LIMIT 1`,
            [customerId],
          );
          const previousProfile = planRows[0]?.mikrotik_profile_name ?? 'default';

          const updateRes = await client.query<{ id: string }>(
            `UPDATE customers
                SET isolate_status   = 'pppoe_profile',
                    isolated_at      = $2::timestamptz,
                    isolation_method = 'pppoe_profile',
                    updated_at       = now(),
                    record_version   = record_version + 1
              WHERE id = $1
                AND isolate_status = 'normal'
              RETURNING id::text`,
            [customerId, now],
          );

          if (updateRes.rowCount === 0) {
            return false;
          }

          await client.query(
            `INSERT INTO isolation_suspensions (
               customer_id, invoice_id, suspension_kind, method,
               previous_profile, applied_profile, notes
             ) VALUES (
               $1, $2, 'isolation', 'pppoe_profile',
               $3, $4, $5
             )`,
            [
              customerId,
              invoiceId,
              previousProfile,
              'ISOLIR',
              `Auto-isolir: jatuh tempo ${candidate.due_date} (lewat ${candidate.days_overdue} hari)`,
            ],
          );

          const dedupeKey = `isolate:${candidate.customer_id}:${candidate.due_date}`;
          await client.query(
            `INSERT INTO outbox_events (
               aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
             ) VALUES (
               'customer', $1, 'network.isolate.requested', 'network', $2, $3::jsonb
             )
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
            [
              customerId,
              dedupeKey,
              JSON.stringify({
                customerId: candidate.customer_id,
                actionType: 'isolate',
                trigger: 'auto_isolation_worker',
                invoiceNumber: candidate.invoice_number,
                daysOverdue: candidate.days_overdue,
              }),
            ],
          );

          return true;
        });

        if (isolated) {
          isolatedCount++;
          this.logger.info({
            msg: 'customer_auto_isolated',
            customerId: candidate.customer_id,
            customerCode: candidate.customer_code,
            pppoeUsername: candidate.pppoe_username,
            daysOverdue: candidate.days_overdue,
            invoiceNumber: candidate.invoice_number,
          });
        }
      }

      return { examined: rows.length, isolated: isolatedCount };
    } finally {
      this.running = false;
    }
  }
}
