/**
 * TicketService (Fase 8.4)
 * ---------------------------------------------------------------------------
 * Mengelola pembuatan tiket, pencegahan duplikat auto-monitoring OLT via
 * `dedupe_key`, dan penyelesaian tiket yang secara atomik memotong stok
 * consumable (kabel, fast connector, splitter) di transaksi yang sama.
 */
import { randomBytes } from 'node:crypto';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import {
  withTransaction,
  type Connectable,
  type ReleasableClient,
} from '../../../core/database/transaction.js';
import { InventoryDao } from '../../inventory/dao/InventoryDao.js';
import { TicketDao, type TroubleTicketRow, type TicketStatus } from '../dao/TicketDao.js';

export interface TroubleTicketDto {
  readonly id: string;
  readonly ticketNumber: string;
  readonly customerId: string | null;
  readonly customerCode: string | null;
  readonly customerName: string | null;
  readonly ticketSource: string;
  readonly autoCreatedRule: string | null;
  readonly dedupeKey: string | null;
  readonly judul: string;
  readonly deskripsi: string | null;
  readonly priority: string;
  readonly status: TicketStatus;
  readonly resolutionNote: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}

export interface CreateTicketInput {
  readonly customerId?: bigint | undefined;
  readonly opticalPointId?: bigint | undefined;
  readonly ticketSource?: 'customer' | 'auto_monitoring' | 'staff' | 'agent' | 'call_center' | undefined;
  readonly autoCreatedRule?: 'optical_los' | 'optical_low_rx' | 'pppoe_offline' | null | undefined;
  readonly dedupeKey?: string | null | undefined;
  readonly judul: string;
  readonly deskripsi?: string | undefined;
  readonly priority?: 'low' | 'medium' | 'high' | 'critical' | undefined;
}

export interface ResolveTicketInput {
  readonly ticketId: bigint;
  readonly resolutionNote: string;
  readonly consumablesUsed?: Array<{
    consumableId: bigint;
    warehouseId: bigint;
    qty: number;
  }> | undefined;
}

function toTicketDto(t: TroubleTicketRow): TroubleTicketDto {
  return {
    id: t.id.toString(),
    ticketNumber: t.ticket_number,
    customerId: t.customer_id !== null ? t.customer_id.toString() : null,
    customerCode: t.customer_code ?? null,
    customerName: t.customer_name ?? null,
    ticketSource: t.ticket_source,
    autoCreatedRule: t.auto_created_rule,
    dedupeKey: t.dedupe_key,
    judul: t.judul,
    deskripsi: t.deskripsi,
    priority: t.ticket_priority,
    status: t.ticket_status,
    resolutionNote: t.resolution_note,
    resolvedAt: t.resolved_at,
    createdAt: t.created_at,
  };
}

export class TicketService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async listTickets(): Promise<{ data: TroubleTicketDto[] }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new TicketDao(client);
      const rows = await dao.listTickets(40);
      return { data: rows.map(toTicketDto) };
    });
  }

  async createTicket(input: CreateTicketInput): Promise<TroubleTicketDto | null> {
    const judul = input.judul.trim();
    if (judul === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Judul tiket tidak boleh kosong');
    }

    const now = new Date();
    const stamp = now.toISOString().slice(0, 7).replace('-', '');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    const ticketNumber = `TKT-${stamp}-${suffix}`;

    return withTransaction(this.pool, async (client) => {
      const dao = new TicketDao(client);
      const row = await dao.insertTicketIdempotent({
        ticketNumber,
        customerId: input.customerId ?? null,
        opticalPointId: input.opticalPointId ?? null,
        ticketSource: input.ticketSource ?? 'staff',
        autoCreatedRule: input.autoCreatedRule ?? null,
        dedupeKey: input.dedupeKey ?? null,
        judul,
        deskripsi: input.deskripsi?.trim() || null,
        priority: input.priority ?? 'medium',
      });
      return row ? toTicketDto(row) : null;
    });
  }

  async resolveTicket(input: ResolveTicketInput): Promise<TroubleTicketDto> {
    const note = input.resolutionNote.trim();
    if (note === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Catatan penyelesaian tiket wajib diisi');
    }

    const now = new Date();
    return withTransaction(this.pool, async (client) => {
      const ticketDao = new TicketDao(client);
      const inventoryDao = new InventoryDao(client);

      const resolved = await ticketDao.resolveTicket(input.ticketId, note, now);
      if (!resolved) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Tiket tidak ditemukan atau sudah dihapus');
      }

      // Potong stok consumable jika teknisi mencatat penggunaan bahan/kabel
      if (input.consumablesUsed && input.consumablesUsed.length > 0) {
        for (const item of input.consumablesUsed) {
          if (item.qty > 0) {
            await inventoryDao.recordConsumableOut({
              consumableId: item.consumableId,
              warehouseId: item.warehouseId,
              qtyOut: item.qty,
              ticketId: input.ticketId,
              referenceNo: `TKT-USE-${resolved.ticket_number}`,
              notes: `Pemakaian material untuk penyelesaian ${resolved.ticket_number}`,
            });
          }
        }
      }

      return toTicketDto(resolved);
    });
  }
}
