import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import type { Logger } from '../../../core/logger.js';
import type { MikroTikTransport } from '../../../integrations/mikrotik/FakeMikroTikTransport.js';

interface OverdueCandidateRow {
  readonly customer_id: string;
  readonly customer_code: string;
  readonly full_name: string;
  readonly phone: string | null;
  readonly pppoe_username: string;
  readonly router_kode: string | null;
  readonly invoice_id: string;
  readonly invoice_number: string;
  readonly due_date: string;
  readonly total_idr: string;
}

export interface AutoIsolirRunResult {
  readonly checked: number;
  readonly suspendedCount: number;
  readonly failedCount: number;
  readonly details: Array<{
    readonly customerCode: string;
    readonly fullName: string;
    readonly pppoeUsername: string;
    readonly invoiceNumber: string;
    readonly status: 'suspended' | 'failed';
    readonly reason?: string;
  }>;
}

export class AutoIsolirService {
  private pollingTimer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(
    private readonly pool: Connectable<ReleasableClient>,
    private readonly mikrotikTransport: MikroTikTransport,
    private readonly logger?: Logger,
  ) {}

  async processOverdueCustomers(): Promise<AutoIsolirRunResult> {
    const candidates = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<OverdueCandidateRow>(
        `SELECT DISTINCT ON (c.id)
                c.id::text AS customer_id,
                c.customer_code,
                c.full_name,
                c.phone,
                c.pppoe_username,
                r.kode AS router_kode,
                i.id::text AS invoice_id,
                i.invoice_number,
                i.due_date::text AS due_date,
                i.total_idr::text AS total_idr
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
           LEFT JOIN network_routers r ON r.id = c.network_router_id
          WHERE c.deleted_at IS NULL
            AND c.customer_status = 'active'
            AND c.pppoe_username IS NOT NULL
            AND c.pppoe_username <> ''
            AND i.invoice_status IN ('issued', 'unpaid', 'overdue', 'partial')
            AND i.due_date < (NOW() AT TIME ZONE 'Asia/Jakarta')::date
            AND (
              c.promise_to_pay_until IS NULL
              OR c.promise_to_pay_until < NOW()
            )
          ORDER BY c.id, i.due_date ASC`,
      );
      return rows;
    });

    const masterRouterKode = await this.resolveDefaultRouterKode();
    let suspendedCount = 0;
    let failedCount = 0;
    const details: AutoIsolirRunResult['details'] = [];

    for (const item of candidates) {
      const targetRouterKode = item.router_kode || masterRouterKode;
      if (!targetRouterKode) {
        failedCount += 1;
        details.push({
          customerCode: item.customer_code,
          fullName: item.full_name,
          pppoeUsername: item.pppoe_username,
          invoiceNumber: item.invoice_number,
          status: 'failed',
          reason: 'Router MikroTik aktif tidak ditemukan',
        });
        continue;
      }

      try {
        const session = await this.mikrotikTransport.openSession(targetRouterKode);
        try {
          await session.setPppSecretDisabled(item.pppoe_username, true);
          await session.kickActiveSession(item.pppoe_username);
        } finally {
          await session.close();
        }

        await withTransaction(this.pool, async (client) => {
          await client.query(
            `UPDATE customers
                SET customer_status = 'suspended',
                    isolate_status = 'isolated',
                    isolated_at = COALESCE(isolated_at, NOW()),
                    isolation_method = 'ppp_disable',
                    updated_at = NOW(),
                    record_version = record_version + 1
              WHERE id = $1
                AND deleted_at IS NULL`,
            [item.customer_id],
          );

          await client.query(
            `UPDATE invoices
                SET invoice_status = 'overdue',
                    updated_at = NOW(),
                    record_version = record_version + 1
              WHERE id = $1
                AND invoice_status IN ('issued', 'unpaid')`,
            [item.invoice_id],
          );

          if (item.phone && item.phone.trim() !== '') {
            await client.query(
              `INSERT INTO outbox_events (
                 aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
               ) VALUES (
                 'customer', $1, 'notif.customer_isolated', 'whatsapp', $2, $3::jsonb
               )
               ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
              [
                item.customer_id,
                `auto_isolir:${item.customer_id}:${item.invoice_id}`,
                JSON.stringify({
                  customerId: item.customer_id,
                  recipientPhone: item.phone.trim(),
                  recipientName: item.full_name,
                  customerCode: item.customer_code,
                  invoiceNumber: item.invoice_number,
                  dueDate: item.due_date,
                  amountIdr: item.total_idr,
                }),
              ],
            );
          }
        });

        suspendedCount += 1;
        details.push({
          customerCode: item.customer_code,
          fullName: item.full_name,
          pppoeUsername: item.pppoe_username,
          invoiceNumber: item.invoice_number,
          status: 'suspended',
        });
      } catch (err) {
        failedCount += 1;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger?.error({
          msg: 'auto_isolir_customer_failed',
          customerCode: item.customer_code,
          pppoeUsername: item.pppoe_username,
          error: msg,
        });
        details.push({
          customerCode: item.customer_code,
          fullName: item.full_name,
          pppoeUsername: item.pppoe_username,
          invoiceNumber: item.invoice_number,
          status: 'failed',
          reason: msg,
        });
      }
    }

    return {
      checked: candidates.length,
      suspendedCount,
      failedCount,
      details,
    };
  }

  async restoreCustomerAccess(customerId: bigint | string): Promise<boolean> {
    const info = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        pppoe_username: string | null;
        router_kode: string | null;
        plan_profile: string | null;
      }>(
        `SELECT c.pppoe_username,
                r.kode AS router_kode,
                p.mikrotik_profile_name AS plan_profile
           FROM customers c
           LEFT JOIN network_routers r ON r.id = c.network_router_id
           LEFT JOIN service_plans p ON p.id = c.plan_id
          WHERE c.id = $1 AND c.deleted_at IS NULL
          LIMIT 1`,
        [customerId],
      );
      return rows[0] ?? null;
    });

    if (!info?.pppoe_username) return false;
    const routerKode = info.router_kode || (await this.resolveDefaultRouterKode());
    if (!routerKode) return false;

    const session = await this.mikrotikTransport.openSession(routerKode);
    try {
      await session.setPppSecretDisabled(info.pppoe_username, false);
      if (info.plan_profile) {
        await session.setPppSecretProfile(info.pppoe_username, info.plan_profile);
      }
      await session.kickActiveSession(info.pppoe_username);
    } finally {
      await session.close();
    }

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE customers
            SET customer_status = 'active',
                isolate_status = 'normal',
                isolated_at = NULL,
                updated_at = NOW(),
                record_version = record_version + 1
          WHERE id = $1`,
        [customerId],
      );
    });

    return true;
  }

  startScheduler(intervalMs = 15 * 60 * 1000): void {
    if (this.pollingTimer) return;

    const run = async () => {
      if (this.isRunning) return;
      this.isRunning = true;
      try {
        const res = await this.processOverdueCustomers();
        if (res.suspendedCount > 0 || res.failedCount > 0) {
          this.logger?.info({
            msg: 'auto_isolir_batch_done',
            checked: res.checked,
            suspended: res.suspendedCount,
            failed: res.failedCount,
          });
        }
      } catch (err) {
        this.logger?.error({
          msg: 'auto_isolir_scheduler_error',
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.isRunning = false;
      }
    };

    setTimeout(() => void run(), 15_000);
    this.pollingTimer = setInterval(() => void run(), intervalMs);
  }

  private async resolveDefaultRouterKode(): Promise<string | null> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{ kode: string }>(
        `SELECT kode FROM network_routers
          WHERE is_active = TRUE
          ORDER BY is_master DESC, id ASC
          LIMIT 1`,
      );
      return rows[0]?.kode ?? null;
    });
  }
}