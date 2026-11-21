/**
 * InventoryDao (Fase 8.3 & 8.4)
 * ---------------------------------------------------------------------------
 * Menegakkan aturan .clinerules §1:
 *  - `device_movements` dan `consumable_inventory` adalah APPEND-ONLY
 *    (tidak pernah di-UPDATE / DELETE).
 *  - Perubahan status `device_inventory` selalu dilakukan dalam satu transaksi
 *    bersama INSERT `device_movements`.
 *  - Perubahan stok `consumable_inventory` mengunci baris `consumables` dengan
 *    `FOR UPDATE` dan memastikan `stock_after_qty >= 0`.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export type DeviceStatus =
  | 'in_stock'
  | 'in_transit'
  | 'with_technician'
  | 'installed'
  | 'returned'
  | 'retired'
  | 'lost';

export interface DeviceInventoryRow {
  readonly id: bigint;
  readonly category_kode: string;
  readonly device_serial_number: string;
  readonly device_mac_address: string | null;
  readonly device_label: string | null;
  readonly device_status: DeviceStatus;
  readonly vendor: string | null;
  readonly model: string | null;
  readonly held_by_user_id: bigint | null;
  readonly assigned_customer_id: bigint | null;
  readonly customer_code?: string | null;
  readonly created_at: string;
}

export interface DeviceMovementRow {
  readonly id: bigint;
  readonly device_id: bigint;
  readonly device_serial_number?: string;
  readonly action_kode: string;
  readonly from_status: string | null;
  readonly to_status: string;
  readonly reference_no: string | null;
  readonly notes: string | null;
  readonly occurred_at: string;
}

export interface ConsumableStockRow {
  readonly consumable_id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly kategori: string;
  readonly satuan: string;
  readonly stok_minimum: number;
  readonly current_stock: number;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class InventoryDao {
  constructor(private readonly db: TxClient) {}

  async listDevices(limit = 50): Promise<DeviceInventoryRow[]> {
    const { rows } = await this.db.query<DeviceInventoryRow>(
      `SELECT d.id,
              dc.kode AS category_kode,
              d.device_serial_number,
              d.device_mac_address::text AS device_mac_address,
              d.device_label,
              d.device_status,
              d.vendor,
              d.model,
              d.held_by_user_id,
              d.assigned_customer_id,
              c.customer_code,
              d.created_at::text AS created_at
         FROM device_inventory d
         JOIN device_categories dc ON dc.id = d.device_category_id
         LEFT JOIN customers c ON c.id = d.assigned_customer_id
        WHERE d.deleted_at IS NULL
        ORDER BY d.id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      held_by_user_id: r.held_by_user_id !== null ? toBigInt(r.held_by_user_id) : null,
      assigned_customer_id:
        r.assigned_customer_id !== null ? toBigInt(r.assigned_customer_id) : null,
    }));
  }

  async listMovements(limit = 30): Promise<DeviceMovementRow[]> {
    const { rows } = await this.db.query<DeviceMovementRow>(
      `SELECT m.id,
              m.device_id,
              d.device_serial_number,
              at.kode AS action_kode,
              m.from_status,
              m.to_status,
              m.reference_no,
              m.notes,
              m.occurred_at::text AS occurred_at
         FROM device_movements m
         JOIN device_inventory d ON d.id = m.device_id
         JOIN inventory_action_types at ON at.id = m.action_type_id
        ORDER BY m.id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      device_id: toBigInt(r.device_id),
    }));
  }

  async moveDeviceWithAudit(input: {
    deviceId: bigint;
    toStatus: DeviceStatus;
    actionKode: string;
    assignedCustomerId?: bigint | null | undefined;
    heldByUserId?: bigint | null | undefined;
    ticketId?: bigint | null | undefined;
    referenceNo?: string | null | undefined;
    notes?: string | null | undefined;
  }): Promise<{ deviceId: bigint; fromStatus: DeviceStatus; toStatus: DeviceStatus; movementId: bigint }> {
    const locked = await this.db.query<{ id: bigint; device_status: DeviceStatus }>(
      `SELECT id, device_status
         FROM device_inventory
        WHERE id = $1 AND deleted_at IS NULL
        FOR UPDATE`,
      [input.deviceId],
    );
    const current = locked.rows[0];
    if (!current) {
      throw new Error(`Device ${input.deviceId} tidak ditemukan`);
    }

    await this.db.query(
      `UPDATE device_inventory
          SET device_status        = $2,
              assigned_customer_id = $3,
              held_by_user_id      = $4,
              record_version       = record_version + 1
        WHERE id = $1`,
      [
        input.deviceId,
        input.toStatus,
        input.assignedCustomerId ?? null,
        input.heldByUserId ?? null,
      ],
    );

    const { rows: movRows } = await this.db.query<{ id: bigint }>(
      `INSERT INTO device_movements (
         device_id, action_type_id, from_status, to_status,
         to_user_id, ticket_id, reference_no, notes
       ) VALUES (
         $1,
         (SELECT id FROM inventory_action_types WHERE kode = $2 LIMIT 1),
         $3,
         $4,
         $5,
         $6,
         $7,
         $8
       )
       RETURNING id`,
      [
        input.deviceId,
        input.actionKode,
        current.device_status,
        input.toStatus,
        input.heldByUserId ?? null,
        input.ticketId ?? null,
        input.referenceNo ?? null,
        input.notes ?? null,
      ],
    );

    return {
      deviceId: toBigInt(current.id),
      fromStatus: current.device_status,
      toStatus: input.toStatus,
      movementId: toBigInt(movRows[0]!.id),
    };
  }

  async recordConsumableOut(input: {
    consumableId: bigint;
    warehouseId: bigint;
    qtyOut: number;
    ticketId?: bigint | null | undefined;
    referenceNo: string;
    notes?: string | null | undefined;
  }): Promise<{ ledgerId: bigint; stockAfterQty: number }> {
    await this.db.query(`SELECT id FROM consumables WHERE id = $1 FOR UPDATE`, [
      input.consumableId,
    ]);

    const prevRes = await this.db.query<{ stock_after_qty: number }>(
      `SELECT stock_after_qty::int AS stock_after_qty
         FROM consumable_inventory
        WHERE consumable_id = $1 AND warehouse_id = $2
        ORDER BY occurred_at DESC, id DESC
        LIMIT 1`,
      [input.consumableId, input.warehouseId],
    );

    const currentStock = prevRes.rows[0]?.stock_after_qty ?? 0;
    const stockAfter = currentStock - input.qtyOut;
    if (stockAfter < 0) {
      throw new Error(`Stok consumable ${input.consumableId} tidak mencukupi (tersedia ${currentStock}, diminta ${input.qtyOut})`);
    }

    const { rows } = await this.db.query<{ id: bigint }>(
      `INSERT INTO consumable_inventory (
         consumable_id, warehouse_id, movement_type, qty_change,
         stock_after_qty, ticket_id, reference_no, notes
       ) VALUES (
         $1, $2, 'out', $3,
         $4, $5, $6, $7
       )
       RETURNING id`,
      [
        input.consumableId,
        input.warehouseId,
        -Math.abs(input.qtyOut),
        stockAfter,
        input.ticketId ?? null,
        input.referenceNo,
        input.notes ?? null,
      ],
    );

    return { ledgerId: toBigInt(rows[0]!.id), stockAfterQty: stockAfter };
  }

  async listConsumableStock(): Promise<ConsumableStockRow[]> {
    const { rows } = await this.db.query<ConsumableStockRow>(
      `SELECT c.id AS consumable_id,
              c.kode,
              c.nama,
              c.kategori,
              c.satuan,
              c.stok_minimum::int AS stok_minimum,
              COALESCE(
                (SELECT ci.stock_after_qty
                   FROM consumable_inventory ci
                  WHERE ci.consumable_id = c.id
                  ORDER BY ci.occurred_at DESC, ci.id DESC
                  LIMIT 1),
                0
              )::int AS current_stock
         FROM consumables c
        WHERE c.is_active = TRUE
        ORDER BY c.kode ASC`,
    );
    return rows.map((r) => ({ ...r, consumable_id: toBigInt(r.consumable_id) }));
  }
}

