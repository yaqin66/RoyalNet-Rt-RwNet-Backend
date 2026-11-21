import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { InventoryDao, type DeviceStatus } from '../dao/InventoryDao.js';

export interface InventoryStockItemRow {
  id: string;
  item_code: string;
  category: string;
  item_name: string;
  brand_model: string | null;
  serial_number: string | null;
  mac_address: string | null;
  qty: number;
  uom: string;
  unit_price: number;
  total_price: number;
  status: string;
  assigned_customer_code: string | null;
  notes: string | null;
  created_at: string;
}

export class InventoryService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async getOverview() {
    return withTransaction(this.pool, async (client) => {
      const dao = new InventoryDao(client);
      const [devices, movements, consumables] = await Promise.all([
        dao.listDevices(50),
        dao.listMovements(30),
        dao.listConsumableStock(),
      ]);
      return {
        data: {
          devices: devices.map((d) => ({
            ...d,
            id: d.id.toString(),
            held_by_user_id: d.held_by_user_id?.toString() ?? null,
            assigned_customer_id: d.assigned_customer_id?.toString() ?? null,
          })),
          movements: movements.map((m) => ({
            ...m,
            id: m.id.toString(),
            device_id: m.device_id.toString(),
          })),
          consumables: consumables.map((c) => ({
            ...c,
            consumable_id: c.consumable_id.toString(),
          })),
        },
      };
    });
  }

  async moveDevice(input: {
    deviceId: bigint;
    toStatus: DeviceStatus;
    assignedCustomerId?: bigint | null | undefined;
    heldByUserId?: bigint | null | undefined;
    referenceNo?: string | undefined;
    notes?: string | undefined;
  }) {
    return withTransaction(this.pool, async (client) => {
      const dao = new InventoryDao(client);
      const res = await dao.moveDeviceWithAudit({
        deviceId: input.deviceId,
        toStatus: input.toStatus,
        actionKode: input.toStatus === 'installed' ? 'INSTALL_CUSTOMER' : 'MOVE_STATUS',
        assignedCustomerId: input.assignedCustomerId ?? null,
        heldByUserId: input.heldByUserId ?? null,
        referenceNo: input.referenceNo ?? null,
        notes: input.notes ?? null,
      });
      return {
        deviceId: res.deviceId.toString(),
        fromStatus: res.fromStatus,
        toStatus: res.toStatus,
        movementId: res.movementId.toString(),
      };
    });
  }

  async listStockItems(filters?: { search?: string; status?: string; category?: string }) {
    return withTransaction(this.pool, async (client) => {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (filters?.search && filters.search.trim() !== '') {
        params.push(`%${filters.search.trim()}%`);
        const idx = params.length;
        conditions.push(
          `(item_name ILIKE $${idx} OR item_code ILIKE $${idx} OR COALESCE(brand_model, '') ILIKE $${idx} OR COALESCE(serial_number, '') ILIKE $${idx} OR COALESCE(mac_address, '') ILIKE $${idx} OR COALESCE(assigned_customer_code, '') ILIKE $${idx})`,
        );
      }

      if (filters?.status && filters.status !== 'all') {
        params.push(filters.status);
        conditions.push(`status = $${params.length}`);
      }

      if (filters?.category && filters.category !== 'all') {
        params.push(filters.category);
        conditions.push(`category = $${params.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const { rows } = await client.query<{
        id: string;
        item_code: string;
        category: string;
        item_name: string;
        brand_model: string | null;
        serial_number: string | null;
        mac_address: string | null;
        qty: string;
        uom: string;
        unit_price: string;
        total_price: string;
        status: string;
        assigned_customer_code: string | null;
        notes: string | null;
        created_at: string;
      }>(
        `SELECT id::text,
                item_code,
                category,
                item_name,
                brand_model,
                serial_number,
                mac_address,
                qty::text AS qty,
                uom,
                unit_price::text AS unit_price,
                total_price::text AS total_price,
                status,
                assigned_customer_code,
                notes,
                created_at::text AS created_at
           FROM inventory_stock_items
           ${whereClause}
          ORDER BY id DESC`,
        params,
      );

      const items: InventoryStockItemRow[] = rows.map((r) => ({
        ...r,
        qty: Number(r.qty),
        unit_price: Number(r.unit_price),
        total_price: Number(r.total_price),
      }));

      const totalAssetValue = items.reduce((sum, item) => sum + item.total_price, 0);
      const totalUnits = items.reduce((sum, item) => sum + item.qty, 0);

      return {
        items,
        summary: {
          totalItems: items.length,
          totalUnits,
          totalAssetValue,
        },
      };
    });
  }

  async createStockItem(input: {
    category?: string;
    itemName: string;
    brandModel?: string | null;
    serialNumber?: string | null;
    macAddress?: string | null;
    qty: number;
    uom: string;
    unitPrice: number;
    status?: string;
    assignedCustomerCode?: string | null;
    notes?: string | null;
  }): Promise<InventoryStockItemRow> {
    return withTransaction(this.pool, async (client) => {
      const code = `INV-${Date.now().toString().slice(-6)}`;
      const { rows } = await client.query<{
        id: string;
        item_code: string;
        category: string;
        item_name: string;
        brand_model: string | null;
        serial_number: string | null;
        mac_address: string | null;
        qty: string;
        uom: string;
        unit_price: string;
        total_price: string;
        status: string;
        assigned_customer_code: string | null;
        notes: string | null;
        created_at: string;
      }>(
        `INSERT INTO inventory_stock_items (
           item_code, category, item_name, brand_model,
           serial_number, mac_address, qty, uom,
           unit_price, status, assigned_customer_code, notes
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6, $7::numeric, $8,
           $9::numeric, $10, $11, $12
         )
         RETURNING id::text, item_code, category, item_name, brand_model,
                   serial_number, mac_address, qty::text, uom,
                   unit_price::text, total_price::text, status,
                   assigned_customer_code, notes, created_at::text`,
        [
          code,
          input.category || 'device',
          input.itemName.trim(),
          input.brandModel?.trim() || null,
          input.serialNumber?.trim() || null,
          input.macAddress?.trim() || null,
          input.qty,
          input.uom.trim() || 'Unit',
          input.unitPrice,
          input.status || 'in_stock',
          input.assignedCustomerCode?.trim() || null,
          input.notes?.trim() || null,
        ],
      );

      const saved = rows[0]!;
      return {
        ...saved,
        qty: Number(saved.qty),
        unit_price: Number(saved.unit_price),
        total_price: Number(saved.total_price),
      };
    });
  }

  async updateStockItem(
    id: string,
    input: {
      category?: string;
      itemName: string;
      brandModel?: string | null;
      serialNumber?: string | null;
      macAddress?: string | null;
      qty: number;
      uom: string;
      unitPrice: number;
      status?: string;
      assignedCustomerCode?: string | null;
      notes?: string | null;
    },
  ): Promise<InventoryStockItemRow | null> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        id: string;
        item_code: string;
        category: string;
        item_name: string;
        brand_model: string | null;
        serial_number: string | null;
        mac_address: string | null;
        qty: string;
        uom: string;
        unit_price: string;
        total_price: string;
        status: string;
        assigned_customer_code: string | null;
        notes: string | null;
        created_at: string;
      }>(
        `UPDATE inventory_stock_items
            SET category = COALESCE($2, category),
                item_name = $3,
                brand_model = $4,
                serial_number = $5,
                mac_address = $6,
                qty = $7::numeric,
                uom = $8,
                unit_price = $9::numeric,
                status = COALESCE($10, status),
                assigned_customer_code = $11,
                notes = $12,
                updated_at = NOW()
          WHERE id::text = $1
          RETURNING id::text, item_code, category, item_name, brand_model,
                    serial_number, mac_address, qty::text, uom,
                    unit_price::text, total_price::text, status,
                    assigned_customer_code, notes, created_at::text`,
        [
          id,
          input.category ?? null,
          input.itemName.trim(),
          input.brandModel?.trim() || null,
          input.serialNumber?.trim() || null,
          input.macAddress?.trim() || null,
          input.qty,
          input.uom.trim() || 'Unit',
          input.unitPrice,
          input.status ?? null,
          input.assignedCustomerCode?.trim() || null,
          input.notes?.trim() || null,
        ],
      );

      if (!rows[0]) return null;
      return {
        ...rows[0],
        qty: Number(rows[0].qty),
        unit_price: Number(rows[0].unit_price),
        total_price: Number(rows[0].total_price),
      };
    });
  }

  async deleteStockItem(id: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(`DELETE FROM inventory_stock_items WHERE id::text = $1`, [id]);
      return (res.rowCount ?? 0) > 0;
    });
  }
}