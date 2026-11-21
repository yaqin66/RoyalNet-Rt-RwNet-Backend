/**
 * TicketDao (Fase 8.4)
 * ---------------------------------------------------------------------------
 * Menangani lifecycle `trouble_tickets` dengan anti-duplikat `dedupe_key`
 * (`ux_trouble_tickets_dedupe_open`) untuk auto-ticket monitoring OLT.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export type TicketStatus =
  | 'open'
  | 'assigned'
  | 'in_progress'
  | 'waiting_parts'
  | 'resolved'
  | 'closed'
  | 'cancelled'
  | 'reopened';

export interface TroubleTicketRow {
  readonly id: bigint;
  readonly ticket_number: string;
  readonly customer_id: bigint | null;
  readonly customer_code?: string | null;
  readonly customer_name?: string | null;
  readonly ticket_source: string;
  readonly auto_created_rule: string | null;
  readonly dedupe_key: string | null;
  readonly judul: string;
  readonly deskripsi: string | null;
  readonly ticket_priority: string;
  readonly ticket_status: TicketStatus;
  readonly resolution_note: string | null;
  readonly resolved_at: string | null;
  readonly created_at: string;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class TicketDao {
  constructor(private readonly db: TxClient) {}

  /**
   * Buat tiket baru. Jika `dedupeKey` diisi dan masih ada tiket terbuka dengan
   * `dedupe_key` yang sama, `ON CONFLICT` akan mengembalikan `null` (idempoten).
   */
  async insertTicketIdempotent(input: {
    ticketNumber: string;
    customerId: bigint | null;
    opticalPointId?: bigint | null | undefined;
    ticketSource: 'customer' | 'auto_monitoring' | 'staff' | 'agent' | 'call_center';
    autoCreatedRule?: 'optical_los' | 'optical_low_rx' | 'pppoe_offline' | null | undefined;
    dedupeKey?: string | null | undefined;
    judul: string;
    deskripsi?: string | null | undefined;
    priority: 'low' | 'medium' | 'high' | 'critical';
  }): Promise<TroubleTicketRow | null> {
    const { rows } = await this.db.query<TroubleTicketRow>(
      `INSERT INTO trouble_tickets (
         ticket_number, customer_id, optical_point_id,
         ticket_source, auto_created_rule, dedupe_key,
         judul, deskripsi, ticket_priority, ticket_status
       ) VALUES (
         $1, $2, $3,
         $4, $5, $6,
         $7, $8, $9, 'open'
       )
       ON CONFLICT (dedupe_key)
       WHERE dedupe_key IS NOT NULL AND ticket_status NOT IN ('closed', 'cancelled', 'resolved')
       DO NOTHING
       RETURNING id, ticket_number, customer_id, ticket_source,
                 auto_created_rule, dedupe_key, judul, deskripsi,
                 ticket_priority, ticket_status, resolution_note,
                 resolved_at::text AS resolved_at,
                 created_at::text AS created_at`,
      [
        input.ticketNumber,
        input.customerId,
        input.opticalPointId ?? null,
        input.ticketSource,
        input.autoCreatedRule ?? null,
        input.dedupeKey ?? null,
        input.judul.slice(0, 200),
        input.deskripsi ?? null,
        input.priority,
      ],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      customer_id: r.customer_id !== null ? toBigInt(r.customer_id) : null,
    };
  }

  async resolveTicket(
    ticketId: bigint,
    resolutionNote: string,
    resolvedAt: Date,
  ): Promise<TroubleTicketRow | null> {
    const { rows } = await this.db.query<TroubleTicketRow>(
      `UPDATE trouble_tickets
          SET ticket_status   = 'resolved',
              resolution_note = $2,
              resolved_at     = $3::timestamptz,
              record_version  = record_version + 1
        WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, ticket_number, customer_id, ticket_source,
                 auto_created_rule, dedupe_key, judul, deskripsi,
                 ticket_priority, ticket_status, resolution_note,
                 resolved_at::text AS resolved_at,
                 created_at::text AS created_at`,
      [ticketId, resolutionNote, resolvedAt],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      customer_id: r.customer_id !== null ? toBigInt(r.customer_id) : null,
    };
  }

  async listTickets(limit = 40): Promise<TroubleTicketRow[]> {
    const { rows } = await this.db.query<TroubleTicketRow>(
      `SELECT t.id,
              t.ticket_number,
              t.customer_id,
              c.customer_code,
              c.full_name AS customer_name,
              t.ticket_source,
              t.auto_created_rule,
              t.dedupe_key,
              t.judul,
              t.deskripsi,
              t.ticket_priority,
              t.ticket_status,
              t.resolution_note,
              t.resolved_at::text AS resolved_at,
              t.created_at::text AS created_at
         FROM trouble_tickets t
         LEFT JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL
        ORDER BY t.id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      customer_id: r.customer_id !== null ? toBigInt(r.customer_id) : null,
    }));
  }
}
