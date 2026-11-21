import type { TxClient } from '../../../core/database/transaction.js';

export interface NearestOdpCandidateRow {
  readonly optical_point_id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly port_capacity: number;
  readonly port_used: number;
  readonly port_free: number;
  readonly distance_m: string;
}

export interface OpticalPointRow {
  readonly id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly point_type: string;
  readonly port_capacity: number;
  readonly port_used: number;
  readonly port_reserved: number;
  readonly status: string;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly allow_new_registration: boolean;
}

export interface RegistrationLeadRow {
  readonly id: bigint;
  readonly lead_number: string;
  readonly full_name: string;
  readonly phone: string;
  readonly address: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly plan_id: bigint | null;
  readonly optical_point_id: bigint | null;
  readonly odp_kode?: string | null;
  readonly distance_to_odp_m: string | null;
  readonly assign_status: string;
  readonly waiting_since: string | null;
  readonly created_at: string;
}

export interface WorkOrderRow {
  readonly id: bigint;
  readonly work_order_number: string;
  readonly lead_id: bigint | null;
  readonly ticket_id: bigint | null;
  readonly customer_id: bigint | null;
  readonly order_kind: string;
  readonly work_order_status: string;
  readonly created_at: string;
}

export interface TopologyServerRow {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly alamat: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
}

export interface TopologyNodeRow extends OpticalPointRow {
  readonly pop_id: string | null;
  readonly parent_point_id: string | null;
  readonly parent_kode: string | null;
  readonly olt_kode: string | null;
  readonly pon_port: string | null;
  readonly address: string | null;
  readonly route_geojson: [number, number][] | null;
}

export interface TopologyCustomerRow {
  readonly id: string;
  readonly customer_code: string;
  readonly full_name: string;
  readonly pppoe_username: string | null;
  readonly customer_status: string;
  readonly isolate_status: string;
  readonly last_optical_status: string;
  readonly last_rx_power_dbm: string | null;
  readonly optical_point_id: string | null;
  readonly odp_kode: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly address: string | null;
  readonly dropcore_route_geojson: [number, number][] | null;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class RegistrationGisDao {
  constructor(private readonly db: TxClient) {}

  async findNearestAvailableOdps(input: {
    latitude: number;
    longitude: number;
    radiusMeters?: number | undefined;
    limit?: number | undefined;
  }): Promise<NearestOdpCandidateRow[]> {
    const { rows } = await this.db.query<NearestOdpCandidateRow>(
      `SELECT optical_point_id,
              kode,
              nama,
              port_capacity::int AS port_capacity,
              port_used::int AS port_used,
              port_free::int AS port_free,
              distance_m::text AS distance_m
         FROM fn_nearest_available_odp($1::numeric, $2::numeric, $3::int, $4::int)`,
      [input.latitude, input.longitude, input.radiusMeters ?? 1000, input.limit ?? 5],
    );
    return rows.map((r) => ({
      ...r,
      optical_point_id: toBigInt(r.optical_point_id),
    }));
  }

  async lockAndReserveOdpPort(opticalPointId: bigint): Promise<OpticalPointRow | null> {
    const locked = await this.db.query<OpticalPointRow>(
      `SELECT id, kode, nama, point_type,
              port_capacity::int AS port_capacity,
              port_used::int AS port_used,
              port_reserved::int AS port_reserved,
              status,
              latitude::text AS latitude,
              longitude::text AS longitude,
              allow_new_registration
         FROM optical_points
        WHERE id = $1
        FOR UPDATE`,
      [opticalPointId],
    );
    const odp = locked.rows[0];
    if (!odp) return null;
    if (
      odp.status !== 'active' ||
      !odp.allow_new_registration ||
      odp.port_used + odp.port_reserved >= odp.port_capacity
    ) {
      return null;
    }

    const updated = await this.db.query<OpticalPointRow>(
      `UPDATE optical_points
          SET port_reserved  = port_reserved + 1,
              record_version = record_version + 1
        WHERE id = $1
          AND port_used + port_reserved < port_capacity
      RETURNING id, kode, nama, point_type,
                port_capacity::int AS port_capacity,
                port_used::int AS port_used,
                port_reserved::int AS port_reserved,
                status,
                latitude::text AS latitude,
                longitude::text AS longitude,
                allow_new_registration`,
      [opticalPointId],
    );
    const row = updated.rows[0];
    return row ? { ...row, id: toBigInt(row.id) } : null;
  }

  async insertLead(input: {
    leadNumber: string;
    fullName: string;
    phone: string;
    address: string | null;
    latitude: number;
    longitude: number;
    planId: bigint | null;
    opticalPointId: bigint | null;
    distanceToOdpM: string | null;
    assignStatus: 'odp_assigned' | 'waiting_list';
    now: Date;
  }): Promise<RegistrationLeadRow> {
    const waitingSince = input.assignStatus === 'waiting_list' ? input.now : null;
    const { rows } = await this.db.query<RegistrationLeadRow>(
      `INSERT INTO registrations_leads (
         lead_number, full_name, phone, address,
         latitude, longitude, plan_id, optical_point_id,
         distance_to_odp_m, assign_status, source, waiting_since
       ) VALUES (
         $1, $2, $3, $4,
         $5::numeric, $6::numeric, $7, $8,
         $9::numeric, $10, 'web', $11::timestamptz
       )
       RETURNING id, lead_number, full_name, phone, address,
                 latitude::text AS latitude,
                 longitude::text AS longitude,
                 plan_id, optical_point_id,
                 distance_to_odp_m::text AS distance_to_odp_m,
                 assign_status,
                 waiting_since::text AS waiting_since,
                 created_at::text AS created_at`,
      [
        input.leadNumber,
        input.fullName,
        input.phone,
        input.address,
        input.latitude,
        input.longitude,
        input.planId,
        input.opticalPointId,
        input.distanceToOdpM,
        input.assignStatus,
        waitingSince,
      ],
    );
    const r = rows[0]!;
    return {
      ...r,
      id: toBigInt(r.id),
      plan_id: r.plan_id !== null ? toBigInt(r.plan_id) : null,
      optical_point_id: r.optical_point_id !== null ? toBigInt(r.optical_point_id) : null,
    };
  }

  async insertInstallationWorkOrder(input: {
    workOrderNumber: string;
    leadId: bigint;
    notes: string | null;
  }): Promise<WorkOrderRow> {
    const { rows } = await this.db.query<WorkOrderRow>(
      `INSERT INTO work_orders (
         work_order_number, lead_id, order_kind, work_order_status, onsite_notes
       ) VALUES (
         $1, $2, 'installation', 'created', $3
       )
       RETURNING id, work_order_number, lead_id, ticket_id, customer_id,
                 order_kind, work_order_status, created_at::text AS created_at`,
      [input.workOrderNumber, input.leadId, input.notes],
    );
    const r = rows[0]!;
    return {
      ...r,
      id: toBigInt(r.id),
      lead_id: r.lead_id !== null ? toBigInt(r.lead_id) : null,
    };
  }

  async listOpticalPoints(): Promise<OpticalPointRow[]> {
    const { rows } = await this.db.query<OpticalPointRow>(
      `SELECT id, kode, nama, point_type,
              port_capacity::int AS port_capacity,
              port_used::int AS port_used,
              port_reserved::int AS port_reserved,
              status,
              latitude::text AS latitude,
              longitude::text AS longitude,
              allow_new_registration
         FROM optical_points
        ORDER BY kode ASC`,
    );
    return rows.map((r) => ({ ...r, id: toBigInt(r.id) }));
  }

  async listLeads(limit = 30): Promise<RegistrationLeadRow[]> {
    const { rows } = await this.db.query<RegistrationLeadRow>(
      `SELECT l.id, l.lead_number, l.full_name, l.phone, l.address,
              l.latitude::text AS latitude,
              l.longitude::text AS longitude,
              l.plan_id, l.optical_point_id,
              op.kode AS odp_kode,
              l.distance_to_odp_m::text AS distance_to_odp_m,
              l.assign_status,
              l.waiting_since::text AS waiting_since,
              l.created_at::text AS created_at
         FROM registrations_leads l
         LEFT JOIN optical_points op ON op.id = l.optical_point_id
        WHERE l.deleted_at IS NULL
        ORDER BY l.id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      plan_id: r.plan_id !== null ? toBigInt(r.plan_id) : null,
      optical_point_id: r.optical_point_id !== null ? toBigInt(r.optical_point_id) : null,
    }));
  }

  async getTopologyGraph(): Promise<{
    servers: TopologyServerRow[];
    nodes: TopologyNodeRow[];
    customers: TopologyCustomerRow[];
  }> {
    const serverRes = await this.db.query<TopologyServerRow>(
      `SELECT id::text, kode, nama, alamat,
              latitude::text AS latitude,
              longitude::text AS longitude
         FROM pops
        WHERE is_active = TRUE
        ORDER BY id ASC`,
    );

    const nodeRes = await this.db.query<TopologyNodeRow>(
      `SELECT op.id, op.kode, op.nama, op.point_type,
              op.port_capacity::int AS port_capacity,
              op.port_used::int AS port_used,
              op.port_reserved::int AS port_reserved,
              op.status,
              op.latitude::text AS latitude,
              op.longitude::text AS longitude,
              op.allow_new_registration,
              op.pop_id::text AS pop_id,
              op.parent_point_id::text AS parent_point_id,
              parent.kode AS parent_kode,
              op.olt_kode,
              op.pon_port,
              op.address,
              op.route_geojson
         FROM optical_points op
         LEFT JOIN optical_points parent ON parent.id = op.parent_point_id
        ORDER BY op.point_type ASC, op.kode ASC`,
    );

    const custRes = await this.db.query<TopologyCustomerRow>(
      `SELECT c.id::text,
              c.customer_code,
              c.full_name,
              c.pppoe_username,
              c.customer_status,
              c.isolate_status,
              c.last_optical_status,
              c.last_rx_power_dbm::text AS last_rx_power_dbm,
              c.optical_point_id::text AS optical_point_id,
              op.kode AS odp_kode,
              c.latitude::text AS latitude,
              c.longitude::text AS longitude,
              c.address,
              c.dropcore_route_geojson
         FROM customers c
         LEFT JOIN optical_points op ON op.id = c.optical_point_id
        WHERE c.deleted_at IS NULL
        ORDER BY c.id DESC`,
    );

    return {
      servers: serverRes.rows.map((s) => ({
        ...s,
        latitude: s.latitude ?? '-6.31790',
        longitude: s.longitude ?? '106.41150',
      })),
      nodes: nodeRes.rows.map((r) => ({ ...r, id: toBigInt(r.id) })),
      customers: custRes.rows,
    };
  }

  async createOpticalPoint(input: {
    kode: string;
    nama: string;
    pointType: 'ODC' | 'ODP';
    parentKode?: string | null;
    oltKode?: string | null;
    ponPort?: string | null;
    portCapacity: number;
    latitude: number;
    longitude: number;
    address?: string | null;
    routeGeojson?: [number, number][] | null;
  }) {
    const normalizedKode = input.kode.trim().toUpperCase();
    const normalizedType = input.pointType.toLowerCase() as 'odc' | 'odp';

    const popRes = await this.db.query<{ id: string }>(
      `SELECT id::text FROM pops WHERE is_active = TRUE ORDER BY id ASC LIMIT 1`,
    );
    const popId = popRes.rows[0]?.id ?? null;

    let parentId: string | null = null;
    if (normalizedType === 'odp' && input.parentKode) {
      const pRes = await this.db.query<{ id: string }>(
        `SELECT id::text FROM optical_points WHERE kode = $1 LIMIT 1`,
        [input.parentKode.trim().toUpperCase()],
      );
      parentId = pRes.rows[0]?.id ?? null;
    }

    const { rows } = await this.db.query(
      `INSERT INTO optical_points (
         pop_id, odc_id, parent_point_id, kode, nama, point_type,
         olt_kode, pon_port, port_capacity, port_used, port_reserved,
         status, latitude, longitude, address, route_geojson, allow_new_registration
       ) VALUES (
         $1, $2, $2, $3, $4, $5,
         $6, $7, $8, 0, 0,
         'active', $9::numeric, $10::numeric, $11, $12::jsonb, $13
       )
       RETURNING id::text AS id, kode, nama, point_type,
                 port_capacity::int AS port_capacity,
                 port_used::int AS port_used,
                 port_reserved::int AS port_reserved,
                 status,
                 latitude::text AS latitude,
                 longitude::text AS longitude,
                 allow_new_registration,
                 pop_id::text AS pop_id,
                 parent_point_id::text AS parent_point_id,
                 olt_kode, pon_port, address, route_geojson`,
      [
        popId,
        parentId,
        normalizedKode,
        input.nama.trim(),
        normalizedType,
        input.oltKode?.trim() || 'olt-01',
        input.ponPort?.trim() || '0/1',
        input.portCapacity,
        input.latitude,
        input.longitude,
        input.address?.trim() || null,
        input.routeGeojson ? JSON.stringify(input.routeGeojson) : null,
        normalizedType === 'odp',
      ],
    );
    return {
      ...rows[0]!,
      id: String(rows[0]!.id),
      parent_kode: input.parentKode?.trim().toUpperCase() ?? null,
    };
  }

  async assignCustomerLocationAndOdp(input: {
    customerId: string;
    opticalPointId: string;
    latitude: number;
    longitude: number;
    dropcoreRouteGeojson?: [number, number][] | null;
  }): Promise<void> {
    await this.db.query(
      `UPDATE customers
          SET optical_point_id = $2,
              latitude = $3::numeric,
              longitude = $4::numeric,
              dropcore_route_geojson = $5::jsonb,
              updated_at = NOW()
        WHERE id = $1 AND deleted_at IS NULL`,
      [
        input.customerId,
        input.opticalPointId,
        input.latitude,
        input.longitude,
        input.dropcoreRouteGeojson ? JSON.stringify(input.dropcoreRouteGeojson) : null,
      ],
    );
  }

  async upsertServerPop(input: {
    kode: string;
    nama: string;
    alamat?: string | null;
    latitude: number;
    longitude: number;
  }): Promise<TopologyServerRow> {
    const normalizedKode = input.kode.trim().toUpperCase();
    const { rows } = await this.db.query<TopologyServerRow>(
      `INSERT INTO pops (kode, nama, alamat, latitude, longitude, is_active)
       VALUES ($1, $2, $3, $4::numeric, $5::numeric, TRUE)
       ON CONFLICT (kode) DO UPDATE
          SET nama = EXCLUDED.nama,
              alamat = COALESCE(EXCLUDED.alamat, pops.alamat),
              latitude = EXCLUDED.latitude,
              longitude = EXCLUDED.longitude,
              is_active = TRUE,
              updated_at = NOW()
       RETURNING id::text, kode, nama, alamat,
                 latitude::text AS latitude,
                 longitude::text AS longitude`,
      [
        normalizedKode,
        input.nama.trim(),
        input.alamat?.trim() || null,
        input.latitude,
        input.longitude,
      ],
    );
    return rows[0]!;
  }
  async updateOpticalPoint(
    id: string,
    input: {
      kode: string;
      nama: string;
      pointType: 'ODC' | 'ODP';
      parentKode?: string | null;
      oltKode?: string | null;
      ponPort?: string | null;
      portCapacity: number;
      latitude: number;
      longitude: number;
      address?: string | null;
      status?: string;
      routeGeojson?: [number, number][] | null;
    },
  ) {
    const normalizedKode = input.kode.trim().toUpperCase();
    const normalizedType = input.pointType.toLowerCase() as 'odc' | 'odp';

    // Pastikan kode baru tidak bentrok dengan titik node lain
    const dupCheck = await this.db.query<{ id: string }>(
      `SELECT id::text FROM optical_points WHERE kode = $1 AND id::text <> $2 LIMIT 1`,
      [normalizedKode, id],
    );
    if (dupCheck.rows[0]) {
      throw new Error(`Kode node '${normalizedKode}' sudah dipakai oleh titik distribusi lain.`);
    }

    let parentId: string | null = null;
    if (normalizedType === 'odp' && input.parentKode) {
      const pRes = await this.db.query<{ id: string }>(
        `SELECT id::text FROM optical_points WHERE kode = $1 AND id::text <> $2 LIMIT 1`,
        [input.parentKode.trim().toUpperCase(), id],
      );
      parentId = pRes.rows[0]?.id ?? null;
    }

    const { rows } = await this.db.query(
      `UPDATE optical_points
          SET kode = $2,
              nama = $3,
              point_type = $4,
              odc_id = $5::bigint,
              parent_point_id = $5::bigint,
              olt_kode = $6,
              pon_port = $7,
              port_capacity = $8::smallint,
              latitude = $9::numeric,
              longitude = $10::numeric,
              address = $11,
              status = COALESCE($12, status),
              route_geojson = COALESCE($13::jsonb, route_geojson),
              allow_new_registration = $14::boolean,
              updated_at = NOW(),
              record_version = record_version + 1
        WHERE id::text = $1
        RETURNING id::text AS id, kode, nama, point_type,
                  port_capacity::int AS port_capacity,
                  port_used::int AS port_used,
                  port_reserved::int AS port_reserved,
                  status,
                  latitude::text AS latitude,
                  longitude::text AS longitude,
                  allow_new_registration,
                  pop_id::text AS pop_id,
                  parent_point_id::text AS parent_point_id,
                  olt_kode, pon_port, address, route_geojson`,
      [
        id,
        normalizedKode,
        input.nama.trim(),
        normalizedType,
        parentId,
        input.oltKode?.trim() || 'olt-01',
        input.ponPort?.trim() || '0/1',
        input.portCapacity,
        input.latitude,
        input.longitude,
        input.address?.trim() || null,
        input.status ?? null,
        input.routeGeojson ? JSON.stringify(input.routeGeojson) : null,
        normalizedType === 'odp',
      ],
    );
    if (!rows[0]) return null;
    return {
      ...rows[0],
      id: String(rows[0].id),
      parent_kode: input.parentKode?.trim().toUpperCase() ?? null,
    };
  }

  async deleteOpticalPoint(id: string): Promise<boolean> {
    // Lepas relasi anak (jika ODC dihapus) dan relasi pelanggan (jika ODP dihapus)
    await this.db.query(
      `UPDATE optical_points SET parent_point_id = NULL WHERE parent_point_id::text = $1`,
      [id],
    );
    await this.db.query(
      `UPDATE customers
          SET optical_point_id = NULL,
              dropcore_route_geojson = NULL,
              updated_at = NOW()
        WHERE optical_point_id::text = $1`,
      [id],
    );
    const res = await this.db.query(`DELETE FROM optical_points WHERE id::text = $1`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async deleteServerPop(id: string): Promise<boolean> {
    await this.db.query(`UPDATE optical_points SET pop_id = NULL WHERE pop_id::text = $1`, [id]);
    const res = await this.db.query(
      `UPDATE pops SET is_active = FALSE, updated_at = NOW() WHERE id::text = $1`,
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async unmapCustomerLocation(customerId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE customers
          SET optical_point_id = NULL,
              latitude = NULL,
              longitude = NULL,
              dropcore_route_geojson = NULL,
              updated_at = NOW()
        WHERE id::text = $1 AND deleted_at IS NULL`,
      [customerId],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
