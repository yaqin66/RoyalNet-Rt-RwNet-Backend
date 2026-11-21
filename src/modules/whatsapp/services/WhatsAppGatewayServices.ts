import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';

export type WaEventType =
  | 'reminder_h3'
  | 'reminder_due'
  | 'payment_paid'
  | 'isolated'
  | 'unisolated'
  | 'manual_test';

export interface WaGatewayConfig {
  provider: string;
  api_url: string;
  api_token: string;
  sender_phone: string | null;
  portal_base_url: string;
  is_enabled: boolean;
  auto_remind_h3: boolean;
  auto_remind_due: boolean;
  auto_notify_paid: boolean;
  auto_notify_isolate: boolean;
  reminder_hour: number;
  tpl_reminder_h3: string;
  tpl_reminder_due: string;
  tpl_payment_paid: string;
  tpl_isolated: string;
}

export function normalizeIndoPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits || digits.length < 9) return null;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

function formatRupiah(amount: string | number): string {
  const num = Number(amount || 0);
  return `Rp ${num.toLocaleString('id-ID')}`;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => vars[key] ?? '');
}

export class WhatsAppGatewayService {
  private schedulerTimer: NodeJS.Timeout | null = null;

  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async getConfig(): Promise<WaGatewayConfig> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<WaGatewayConfig>(
        `SELECT provider, api_url, api_token, sender_phone, portal_base_url,
                is_enabled, auto_remind_h3, auto_remind_due, auto_notify_paid,
                auto_notify_isolate, reminder_hour::int AS reminder_hour,
                tpl_reminder_h3, tpl_reminder_due, tpl_payment_paid, tpl_isolated
           FROM whatsapp_gateway_configs
          WHERE id = 1`,
      );
      return rows[0]!;
    });
  }

  async updateConfig(input: Partial<WaGatewayConfig>): Promise<WaGatewayConfig> {
    return withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE whatsapp_gateway_configs
            SET provider = COALESCE($1, provider),
                api_url = COALESCE($2, api_url),
                api_token = COALESCE($3, api_token),
                sender_phone = COALESCE($4, sender_phone),
                portal_base_url = COALESCE($5, portal_base_url),
                is_enabled = COALESCE($6, is_enabled),
                auto_remind_h3 = COALESCE($7, auto_remind_h3),
                auto_notify_paid = COALESCE($8, auto_notify_paid),
                auto_notify_isolate = COALESCE($9, auto_notify_isolate),
                auto_remind_due = COALESCE($10, auto_remind_due),
                reminder_hour = COALESCE($11::smallint, reminder_hour),
                tpl_reminder_h3 = COALESCE($12, tpl_reminder_h3),
                tpl_reminder_due = COALESCE($13, tpl_reminder_due),
                tpl_payment_paid = COALESCE($14, tpl_payment_paid),
                tpl_isolated = COALESCE($15, tpl_isolated),
                updated_at = NOW()
          WHERE id = 1`,
        [
          input.provider ?? null,
          input.api_url ?? null,
          input.api_token ?? null,
          input.sender_phone ?? null,
          input.portal_base_url ?? null,
          input.is_enabled ?? null,
          input.auto_remind_h3 ?? null,
          input.auto_notify_paid ?? null,
          input.auto_notify_isolate ?? null,
          input.auto_remind_due ?? null,
          input.reminder_hour ?? null,
          input.tpl_reminder_h3 ?? null,
          input.tpl_reminder_due ?? null,
          input.tpl_payment_paid ?? null,
          input.tpl_isolated ?? null,
        ],
      );
      const { rows } = await client.query<WaGatewayConfig>(
        `SELECT * FROM whatsapp_gateway_configs WHERE id = 1`,
      );
      return rows[0]!;
    });
  }

  async listLogs(limit = 50) {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query(
        `SELECT id::text, customer_id::text, invoice_id::text, event_type,
                recipient_phone, recipient_name, message_body, status,
                provider_response, sent_at::text AS sent_at
           FROM whatsapp_outbox_logs
          ORDER BY id DESC
          LIMIT $1::int`,
        [limit],
      );
      return rows;
    });
  }

  /**
   * Mengirim pesan WA via API Gateway dan mencatat log ke database
   */
  async dispatchMessage(params: {
    customerId?: string | null;
    invoiceId?: string | null;
    eventType: WaEventType;
    idempotencyKey?: string | null;
    phone: string;
    recipientName: string;
    message: string;
    forceSend?: boolean;
  }): Promise<{ sent: boolean; status: string; detail: string }> {
    const cfg = await this.getConfig();
    if (!cfg.is_enabled && !params.forceSend) {
      return { sent: false, status: 'skipped', detail: 'WhatsApp Gateway dalam keadaan nonaktif' };
    }

    const normalizedPhone = normalizeIndoPhone(params.phone);
    if (!normalizedPhone) {
      return { sent: false, status: 'failed', detail: 'Nomor WhatsApp pelanggan tidak valid' };
    }

    // Cek idempotency agar pesan H-3 / H-0 tidak terkirim ganda
    if (params.idempotencyKey) {
      const exists = await withTransaction(this.pool, async (client) => {
        const r = await client.query<{ id: string }>(
          `SELECT id::text FROM whatsapp_outbox_logs WHERE idempotency_key = $1 AND status = 'sent' LIMIT 1`,
          [params.idempotencyKey],
        );
        return Boolean(r.rows[0]);
      });
      if (exists) {
        return { sent: false, status: 'skipped', detail: 'Notifikasi sudah pernah dikirim sebelumnya' };
      }
    }

    let status: 'sent' | 'failed' = 'sent';
    let providerResponse = 'OK';

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let payload: Record<string, unknown> = {};

      if (cfg.provider === 'fonnte') {
        headers['Authorization'] = cfg.api_token;
        payload = { target: normalizedPhone, message: params.message, countryCode: '62' };
      } else if (cfg.provider === 'wablas') {
        headers['Authorization'] = cfg.api_token;
        payload = { phone: normalizedPhone, message: params.message };
      } else if (cfg.provider === 'waha') {
        if (cfg.api_token) headers['X-Api-Key'] = cfg.api_token;
        payload = {
          session: 'default',
          chatId: `${normalizedPhone}@c.us`,
          text: params.message,
        };
      } else {
        if (cfg.api_token) headers['Authorization'] = `Bearer ${cfg.api_token}`;
        payload = { phone: normalizedPhone, message: params.message };
      }

      const res = await fetch(cfg.api_url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      providerResponse = text.slice(0, 500);
      if (!res.ok) {
        status = 'failed';
      }
    } catch (err) {
      status = 'failed';
      providerResponse = err instanceof Error ? err.message : 'Network error saat menghubungi gateway WA';
    }

    await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO whatsapp_outbox_logs (
           customer_id, invoice_id, event_type, idempotency_key,
           recipient_phone, recipient_name, message_body, status, provider_response
         ) VALUES (
           $1::bigint, $2::bigint, $3, $4,
           $5, $6, $7, $8, $9
         )
         ON CONFLICT (idempotency_key) DO UPDATE
            SET status = EXCLUDED.status,
                provider_response = EXCLUDED.provider_response,
                sent_at = NOW()`,
        [
          params.customerId ?? null,
          params.invoiceId ?? null,
          params.eventType,
          params.idempotencyKey ?? null,
          normalizedPhone,
          params.recipientName,
          params.message,
          status,
          providerResponse,
        ],
      );
    });

    return { sent: status === 'sent', status, detail: providerResponse };
  }

  /**
   * 1. Jalankan scan tagihan H-3 & Jatuh Tempo (H-0)
   */
  async runScheduledReminders(): Promise<{ h3Sent: number; dueSent: number }> {
    const cfg = await this.getConfig();
    if (!cfg.is_enabled) return { h3Sent: 0, dueSent: 0 };

    let h3Sent = 0;
    let dueSent = 0;

    const candidates = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        invoice_id: string;
        invoice_number: string;
        billing_period: string;
        total_amount: string;
        due_date: string;
        days_left: number;
        customer_id: string;
        customer_code: string;
        full_name: string;
        phone: string | null;
      }>(
        `SELECT i.id::text AS invoice_id,
                i.invoice_number,
                TO_CHAR(i.period_start, 'Month YYYY') AS billing_period,
                i.total_amount::text AS total_amount,
                TO_CHAR(i.due_date, 'DD Mon YYYY') AS due_date,
                (i.due_date::date - CURRENT_DATE)::int AS days_left,
                c.id::text AS customer_id,
                c.customer_code,
                c.full_name,
                c.phone
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
          WHERE i.invoice_status IN ('issued', 'overdue', 'partial')
            AND c.deleted_at IS NULL
            AND c.phone IS NOT NULL
            AND (i.due_date::date - CURRENT_DATE) IN (0, 3)`,
      );
      return rows;
    });

    for (const row of candidates) {
      if (!row.phone) continue;
      const payLink = `${cfg.portal_base_url.replace(/\/+$/, '')}/#portal?inv=${encodeURIComponent(row.invoice_number)}`;
      const vars = {
        nama: row.full_name,
        kode_pelanggan: row.customer_code,
        no_invoice: row.invoice_number,
        periode: row.billing_period.trim(),
        nominal: formatRupiah(row.total_amount),
        jatuh_tempo: row.due_date,
        link_bayar: payLink,
      };

      if (row.days_left === 3 && cfg.auto_remind_h3) {
        const res = await this.dispatchMessage({
          customerId: row.customer_id,
          invoiceId: row.invoice_id,
          eventType: 'reminder_h3',
          idempotencyKey: `inv:${row.invoice_id}:h3`,
          phone: row.phone,
          recipientName: row.full_name,
          message: renderTemplate(cfg.tpl_reminder_h3, vars),
        });
        if (res.sent) h3Sent++;
      } else if (row.days_left === 0 && cfg.auto_remind_due) {
        const res = await this.dispatchMessage({
          customerId: row.customer_id,
          invoiceId: row.invoice_id,
          eventType: 'reminder_due',
          idempotencyKey: `inv:${row.invoice_id}:due`,
          phone: row.phone,
          recipientName: row.full_name,
          message: renderTemplate(cfg.tpl_reminder_due, vars),
        });
        if (res.sent) dueSent++;
      }
    }

    return { h3Sent, dueSent };
  }

  /**
   * 2. Dipanggil saat pembayaran tagihan terkonfirmasi LUNAS (manual/QRIS/payment gateway)
   */
  async notifyPaymentConfirmed(invoiceId: string, paymentMethod = 'QRIS / Transfer'): Promise<void> {
    const cfg = await this.getConfig();
    if (!cfg.is_enabled || !cfg.auto_notify_paid) return;

    const data = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        invoice_id: string;
        invoice_number: string;
        total_amount: string;
        customer_id: string;
        customer_code: string;
        full_name: string;
        phone: string | null;
      }>(
        `SELECT i.id::text AS invoice_id,
                i.invoice_number,
                i.total_amount::text AS total_amount,
                c.id::text AS customer_id,
                c.customer_code,
                c.full_name,
                c.phone
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
          WHERE i.id::text = $1 LIMIT 1`,
        [invoiceId],
      );
      return rows[0] ?? null;
    });

    if (!data || !data.phone) return;

    const waktuBayar = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    const msg = renderTemplate(cfg.tpl_payment_paid, {
      nama: data.full_name,
      kode_pelanggan: data.customer_code,
      no_invoice: data.invoice_number,
      nominal: formatRupiah(data.total_amount),
      waktu_bayar: `${waktuBayar} WIB`,
      metode_bayar: paymentMethod,
    });

    await this.dispatchMessage({
      customerId: data.customer_id,
      invoiceId: data.invoice_id,
      eventType: 'payment_paid',
      idempotencyKey: `inv:${data.invoice_id}:paid`,
      phone: data.phone,
      recipientName: data.full_name,
      message: msg,
    });
  }

  /**
   * 3. Dipanggil saat pelanggan terkena Isolir / Auto-Suspend
   */
  async notifyCustomerIsolated(customerId: string, invoiceId?: string | null): Promise<void> {
    const cfg = await this.getConfig();
    if (!cfg.is_enabled || !cfg.auto_notify_isolate) return;

    const data = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        customer_id: string;
        customer_code: string;
        full_name: string;
        phone: string | null;
        invoice_id: string | null;
        invoice_number: string | null;
        total_amount: string | null;
      }>(
        `SELECT c.id::text AS customer_id,
                c.customer_code,
                c.full_name,
                c.phone,
                i.id::text AS invoice_id,
                i.invoice_number,
                i.total_amount::text AS total_amount
           FROM customers c
           LEFT JOIN invoices i
             ON i.customer_id = c.id
            AND ($2::text IS NULL OR i.id::text = $2::text)
            AND i.invoice_status IN ('issued', 'overdue', 'partial')
          WHERE c.id::text = $1
          ORDER BY i.due_date ASC NULLS LAST
          LIMIT 1`,
        [customerId, invoiceId ?? null],
      );
      return rows[0] ?? null;
    });

    if (!data || !data.phone) return;
    const invNum = data.invoice_number ?? '-';
    const payLink = `${cfg.portal_base_url.replace(/\/+$/, '')}/#portal?inv=${encodeURIComponent(invNum)}`;

    const msg = renderTemplate(cfg.tpl_isolated, {
      nama: data.full_name,
      kode_pelanggan: data.customer_code,
      no_invoice: invNum,
      nominal: formatRupiah(data.total_amount ?? 0),
      link_bayar: payLink,
    });

    const todayKey = new Date().toISOString().slice(0, 10);
    await this.dispatchMessage({
      customerId: data.customer_id,
      invoiceId: data.invoice_id,
      eventType: 'isolated',
      idempotencyKey: `cust:${data.customer_id}:iso:${todayKey}`,
      phone: data.phone,
      recipientName: data.full_name,
      message: msg,
    });
  }

  /**
   * Jalankan pengecekan scheduler setiap 15 menit pada jam reminder yang dikonfigurasi
   */
  startBackgroundScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void (async () => {
        try {
          const cfg = await this.getConfig();
          const wibHour = Number(
            new Intl.DateTimeFormat('en-US', {
              hour: 'numeric',
              hour12: false,
              timeZone: 'Asia/Jakarta',
            }).format(new Date()),
          );
          if (wibHour === cfg.reminder_hour) {
            await this.runScheduledReminders();
          }
        } catch {
          // non-blocking
        }
      })();
    }, 15 * 60 * 1000);
  }
}