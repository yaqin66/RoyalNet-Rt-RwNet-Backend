/**
 * WhatsappDao (Fase 10 — WhatsApp Notification Gateway)
 * ---------------------------------------------------------------------------
 * Menyimpan jejak pengiriman pesan ke `whatsapp_message_logs` secara idempoten
 * (`ux_whatsapp_message_logs_ref`), membaca `notification_templates`, dan
 * memastikan batas kuota harian `whatsapp_devices.daily_limit`.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface WhatsappDeviceRow {
  readonly id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly device_mode: string;
  readonly session_status: string;
  readonly phone_number: string | null;
  readonly daily_limit: number;
  readonly daily_used: number;
  readonly rate_per_minute: number;
  readonly is_default: boolean;
}

export interface NotificationTemplateRow {
  readonly id: bigint;
  readonly kode: string;
  readonly channel: string;
  readonly event_key: string;
  readonly subject: string | null;
  readonly body: string;
  readonly variables_json: string[];
}

export interface WhatsappMessageLogRow {
  readonly id: bigint;
  readonly message_ref: string;
  readonly device_id: bigint | null;
  readonly template_id: bigint | null;
  readonly event_key: string | null;
  readonly recipient_phone: string;
  readonly recipient_name: string | null;
  readonly body_preview: string | null;
  readonly message_status: string;
  readonly provider_message_id: string | null;
  readonly attempt_count: number;
  readonly sent_at: string | null;
  readonly failed_at: string | null;
  readonly created_at: string;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class WhatsappDao {
  constructor(private readonly db: TxClient) {}

  async listDevices(): Promise<WhatsappDeviceRow[]> {
    const { rows } = await this.db.query<WhatsappDeviceRow>(
      `SELECT id, kode, nama, device_mode, session_status, phone_number,
              daily_limit::int AS daily_limit,
              daily_used::int AS daily_used,
              rate_per_minute::int AS rate_per_minute,
              is_default
         FROM whatsapp_devices
        ORDER BY is_default DESC, id ASC`,
    );
    return rows.map((r) => ({ ...r, id: toBigInt(r.id) }));
  }

  async findAvailableDevice(): Promise<WhatsappDeviceRow | null> {
    const { rows } = await this.db.query<WhatsappDeviceRow>(
      `SELECT id, kode, nama, device_mode, session_status, phone_number,
              daily_limit::int AS daily_limit,
              daily_used::int AS daily_used,
              rate_per_minute::int AS rate_per_minute,
              is_default
         FROM whatsapp_devices
        WHERE session_status = 'connected'
          AND daily_used < daily_limit
        ORDER BY is_default DESC, daily_used ASC
        LIMIT 1
        FOR UPDATE`,
    );
    const r = rows[0];
    if (!r) return null;
    return { ...r, id: toBigInt(r.id) };
  }

  async incrementDeviceDailyUsed(deviceId: bigint): Promise<void> {
    await this.db.query(
      `UPDATE whatsapp_devices
          SET daily_used = daily_used + 1,
              updated_at = now()
        WHERE id = $1`,
      [deviceId],
    );
  }

  async findTemplateByEventKey(eventKey: string): Promise<NotificationTemplateRow | null> {
    const { rows } = await this.db.query<NotificationTemplateRow>(
      `SELECT id, kode, channel, event_key, subject, body, variables_json
         FROM notification_templates
        WHERE event_key = $1 AND is_active = TRUE
        LIMIT 1`,
      [eventKey],
    );
    const r = rows[0];
    if (!r) return null;
    return { ...r, id: toBigInt(r.id) };
  }

  async createMessageLog(input: {
    messageRef: string;
    deviceId: bigint | null;
    templateId: bigint | null;
    eventKey: string | null;
    recipientPhone: string;
    recipientName: string | null;
    bodyPreview: string;
    templateVars: Record<string, unknown>;
    invoiceId?: bigint | null | undefined;
    ticketId?: bigint | null | undefined;
    priority?: 'low' | 'normal' | 'high' | 'critical' | undefined;
  }): Promise<WhatsappMessageLogRow | null> {
    const { rows } = await this.db.query<WhatsappMessageLogRow>(
      `INSERT INTO whatsapp_message_logs (
         message_ref, device_id, template_id, event_key,
         recipient_phone, recipient_name, body_preview,
         template_vars_json, invoice_id, ticket_id, priority,
         message_status, attempt_count
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7,
         $8::jsonb, $9, $10, $11,
         'processing', 1
       )
       ON CONFLICT (message_ref) DO NOTHING
       RETURNING id, message_ref, device_id, template_id, event_key,
                 recipient_phone, recipient_name, body_preview,
                 message_status, provider_message_id,
                 attempt_count::int AS attempt_count,
                 sent_at::text AS sent_at,
                 failed_at::text AS failed_at,
                 created_at::text AS created_at`,
      [
        input.messageRef,
        input.deviceId,
        input.templateId,
        input.eventKey,
        input.recipientPhone,
        input.recipientName,
        input.bodyPreview.slice(0, 400),
        JSON.stringify(input.templateVars),
        input.invoiceId ?? null,
        input.ticketId ?? null,
        input.priority ?? 'normal',
      ],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      device_id: r.device_id !== null ? toBigInt(r.device_id) : null,
      template_id: r.template_id !== null ? toBigInt(r.template_id) : null,
    };
  }

  async markMessageSent(
    messageLogId: bigint,
    providerMessageId: string,
    rawResponse: Record<string, unknown>,
  ): Promise<void> {
    await this.db.query(
      `UPDATE whatsapp_message_logs
          SET message_status      = 'sent',
              provider_message_id = $2,
              sent_at             = now(),
              raw_response_json   = $3::jsonb,
              updated_at          = now()
        WHERE id = $1`,
      [messageLogId, providerMessageId, JSON.stringify(rawResponse)],
    );
  }

  async markMessageFailed(
    messageLogId: bigint,
    reason: string,
    rawResponse: Record<string, unknown>,
  ): Promise<void> {
    await this.db.query(
      `UPDATE whatsapp_message_logs
          SET message_status    = 'failed',
              failed_at         = now(),
              failure_reason    = $2,
              raw_response_json = $3::jsonb,
              updated_at        = now()
        WHERE id = $1`,
      [messageLogId, reason.slice(0, 200), JSON.stringify(rawResponse)],
    );
  }

  async listMessageLogs(limit = 40): Promise<WhatsappMessageLogRow[]> {
    const { rows } = await this.db.query<WhatsappMessageLogRow>(
      `SELECT id, message_ref, device_id, template_id, event_key,
              recipient_phone, recipient_name, body_preview,
              message_status, provider_message_id,
              attempt_count::int AS attempt_count,
              sent_at::text AS sent_at,
              failed_at::text AS failed_at,
              created_at::text AS created_at
         FROM whatsapp_message_logs
        ORDER BY id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      device_id: r.device_id !== null ? toBigInt(r.device_id) : null,
      template_id: r.template_id !== null ? toBigInt(r.template_id) : null,
    }));
  }
}
