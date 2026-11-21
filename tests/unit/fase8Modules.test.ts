import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AppError } from '../../src/core/errors/AppError.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import { RegistrationGisService } from '../../src/modules/gis/services/RegistrationGisService.js';
import { InventoryService } from '../../src/modules/inventory/services/InventoryService.js';
import { OltMonitoringService } from '../../src/modules/olt/services/OltMonitoringService.js';
import { TicketService } from '../../src/modules/tickets/services/TicketService.js';

describe('Fase 8.1 & 8.2 — GIS ODP & Work Orders', () => {
  function makeGisPool(hasOdp: boolean) {
    let reserved = false;
    let woCreated = false;

    const pool: Connectable<ReleasableClient> = {
      async connect(): Promise<ReleasableClient> {
        return {
          async query<R extends object = Record<string, unknown>>(
            text: string,
            values: readonly unknown[] = [],
          ): Promise<{ rows: R[]; rowCount: number | null }> {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM fn_nearest_available_odp')) {
              return {
                rows: (hasOdp ? [{
                  optical_point_id: 10n,
                  kode: 'ODP-01',
                  nama: 'ODP 01',
                  port_capacity: 8,
                  port_used: 5,
                  port_free: 2,
                  distance_m: '50.00',
                }] : []) as unknown as R[],
                rowCount: hasOdp ? 1 : 0,
              };
            }
            if (text.includes('FROM optical_points') && text.includes('FOR UPDATE')) {
              return {
                rows: [{
                  id: 10n,
                  kode: 'ODP-01',
                  nama: 'ODP 01',
                  point_type: 'odp',
                  port_capacity: 8,
                  port_used: 5,
                  port_reserved: 1,
                  status: 'active',
                  latitude: '-6.2',
                  longitude: '106.8',
                  allow_new_registration: true,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('UPDATE optical_points') && text.includes('port_reserved + 1')) {
              reserved = true;
              return {
                rows: [{
                  id: 10n,
                  kode: 'ODP-01',
                  nama: 'ODP 01',
                  point_type: 'odp',
                  port_capacity: 8,
                  port_used: 5,
                  port_reserved: 2,
                  status: 'active',
                  latitude: '-6.2',
                  longitude: '106.8',
                  allow_new_registration: true,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('INSERT INTO registrations_leads')) {
              return {
                rows: [{
                  id: 77n,
                  lead_number: String(values[0]),
                  full_name: String(values[1]),
                  phone: String(values[2]),
                  address: null,
                  latitude: String(values[4]),
                  longitude: String(values[5]),
                  plan_id: null,
                  optical_point_id: values[7] as bigint | null,
                  distance_to_odp_m: values[8] as string | null,
                  assign_status: String(values[9]),
                  waiting_since: values[10] ? (values[10] as Date).toISOString() : null,
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('INSERT INTO work_orders')) {
              woCreated = true;
              return {
                rows: [{
                  id: 88n,
                  work_order_number: String(values[0]),
                  lead_id: 77n,
                  ticket_id: null,
                  customer_id: null,
                  order_kind: 'installation',
                  work_order_status: 'created',
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            return { rows: [], rowCount: 1 };
          },
          release(): void {},
        };
      },
    };

    return { pool, wasReserved: () => reserved, wasWoCreated: () => woCreated };
  }

  it('ODP tersedia -> reservasi port FOR UPDATE, status odp_assigned, dan buat work_order instalasi', async () => {
    const { pool, wasReserved, wasWoCreated } = makeGisPool(true);
    const service = new RegistrationGisService(pool);

    const res = await service.submitSelfRegistration({
      fullName: 'Rina Wijaya',
      phone: '081299887766',
      latitude: -6.26,
      longitude: 106.81,
    });

    assert.equal(res.lead.assignStatus, 'odp_assigned');
    assert.equal(res.assignedOdp?.kode, 'ODP-01');
    assert.ok(res.workOrderNumber?.startsWith('WO-'));
    assert.equal(wasReserved(), true);
    assert.equal(wasWoCreated(), true);
  });

  it('ODP penuh -> masuk waiting_list dengan waiting_since terisi', async () => {
    const { pool, wasReserved, wasWoCreated } = makeGisPool(false);
    const service = new RegistrationGisService(pool);

    const res = await service.submitSelfRegistration({
      fullName: 'Doni Pratama',
      phone: '081355667788',
      latitude: -6.3,
      longitude: 106.9,
    });

    assert.equal(res.lead.assignStatus, 'waiting_list');
    assert.ok(res.lead.waitingSince !== null);
    assert.equal(res.assignedOdp, null);
    assert.equal(res.workOrderNumber, null);
    assert.equal(wasReserved(), false);
    assert.equal(wasWoCreated(), false);
  });
});

describe('Fase 8.3 — Inventory Lifecycle & Append-Only Movements', () => {
  it('moveDevice menolak status installed tanpa assignedCustomerId (422)', async () => {
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>() {
            return { rows: [] as unknown as R[], rowCount: 0 };
          },
          release() {},
        };
      },
    };
    const service = new InventoryService(pool);

    await assert.rejects(
      service.moveDevice({ deviceId: 101n, toStatus: 'installed' }),
      (err: unknown) => err instanceof AppError && err.httpStatus === 422,
    );
  });

  it('moveDevice sukses: update status & catat device_movements append-only', async () => {
    let movementInserted = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM device_inventory') && text.includes('FOR UPDATE')) {
              return {
                rows: [{ id: 101n, device_status: 'in_stock' }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('INSERT INTO device_movements')) {
              movementInserted = true;
              return { rows: [{ id: 991n }] as unknown as R[], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };
    const service = new InventoryService(pool);

    const res = await service.moveDevice({
      deviceId: 101n,
      toStatus: 'installed',
      assignedCustomerId: 55n,
    });
    assert.equal(res.fromStatus, 'in_stock');
    assert.equal(res.toStatus, 'installed');
    assert.equal(res.movementId, '991');
    assert.equal(movementInserted, true);
  });
});

describe('Fase 8.4 & 8.5 — OLT Auto-Ticketing & Ticket Resolution with Consumables', () => {
  it('OLT redaman normal (rx = -19 dBm) -> tidak membuat tiket', async () => {
    let readingRecorded = false;
    let ticketCreated = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('INSERT INTO optical_power_readings')) {
              readingRecorded = true;
              return { rows: [{ id: 111n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('INSERT INTO trouble_tickets')) {
              ticketCreated = true;
              return { rows: [{ id: 222n }] as unknown as R[], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };
    const oltService = new OltMonitoringService(pool);

    const res = await oltService.ingestReading({
      customerId: 201n,
      oltId: 1n,
      rxPowerDbm: -19.2,
      opticalStatus: 'ok',
    });
    assert.equal(res.readingId, '111');
    assert.equal(res.ticketCreated, false);
    assert.equal(readingRecorded, true);
    assert.equal(ticketCreated, false);
  });

  it('OLT Rx < -27 dBm -> otomatis membuat trouble ticket & event outbox', async () => {
    let ticketCreated = false;
    let outboxCreated = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('INSERT INTO optical_power_readings')) {
              return { rows: [{ id: 112n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('INSERT INTO trouble_tickets')) {
              ticketCreated = true;
              return {
                rows: [{
                  id: 333n,
                  ticket_number: 'TKT-202611-TEST01',
                  customer_id: 201n,
                  ticket_source: 'auto_monitoring',
                  auto_created_rule: 'optical_low_rx',
                  dedupe_key: 'olt_rx:201',
                  judul: 'Redaman Rendah',
                  deskripsi: 'desc',
                  ticket_priority: 'high',
                  ticket_status: 'open',
                  resolution_note: null,
                  resolved_at: null,
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('INSERT INTO outbox_events')) {
              outboxCreated = true;
              return { rows: [{ id: 444n }] as unknown as R[], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };
    const oltService = new OltMonitoringService(pool);

    const res = await oltService.ingestReading({
      customerId: 201n,
      oltId: 1n,
      rxPowerDbm: -28.5,
      opticalStatus: 'warning',
    });
    assert.equal(res.ticketCreated, true);
    assert.equal(res.ticketNumber, 'TKT-202611-TEST01');
    assert.equal(ticketCreated, true);
    assert.equal(outboxCreated, true);
  });

  it('resolveTicket: menyelesaikan tiket dan memotong stok consumable secara atomik', async () => {
    let consumableDeducted = false;
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('UPDATE trouble_tickets')) {
              return {
                rows: [{
                  id: 555n,
                  ticket_number: 'TKT-202611-0099',
                  customer_id: 201n,
                  ticket_source: 'customer',
                  auto_created_rule: null,
                  dedupe_key: null,
                  judul: 'Internet Lambat',
                  deskripsi: null,
                  ticket_priority: 'medium',
                  ticket_status: 'resolved',
                  resolution_note: 'Ganti fast connector baru',
                  resolved_at: '2026-11-11T00:00:00Z',
                  created_at: '2026-11-11T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('FROM consumable_inventory') && text.includes('WHERE consumable_id = $1')) {
              return { rows: [{ stock_after_qty: 25 }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('INSERT INTO consumable_inventory')) {
              consumableDeducted = true;
              return { rows: [{ id: 888n }] as unknown as R[], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };
    const ticketService = new TicketService(pool);

    const res = await ticketService.resolveTicket({
      ticketId: 555n,
      resolutionNote: 'Ganti fast connector baru',
      consumablesUsed: [{ consumableId: 1n, warehouseId: 1n, qty: 2 }],
    });

    assert.equal(res.status, 'resolved');
    assert.equal(res.resolutionNote, 'Ganti fast connector baru');
    assert.equal(consumableDeducted, true);
  });
});

