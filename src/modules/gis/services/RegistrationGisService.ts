import { randomBytes } from 'node:crypto';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import {
  withTransaction,
  type Connectable,
  type ReleasableClient,
} from '../../../core/database/transaction.js';
import {
  RegistrationGisDao,
  type OpticalPointRow,
  type RegistrationLeadRow,
  type WorkOrderRow,
} from '../dao/RegistrationGisDao.js';
import type { MikroTikTransport } from '../../../integrations/mikrotik/FakeMikroTikTransport.js';

export interface OpticalPointDto {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly pointType: string;
  readonly portCapacity: number;
  readonly portUsed: number;
  readonly portReserved: number;
  readonly portFree: number;
  readonly status: string;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly allowNewRegistration: boolean;
}

export interface RegistrationLeadDto {
  readonly id: string;
  readonly leadNumber: string;
  readonly fullName: string;
  readonly phone: string;
  readonly address: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly planId: string | null;
  readonly opticalPointId: string | null;
  readonly odpKode: string | null;
  readonly distanceToOdpM: string | null;
  readonly assignStatus: string;
  readonly waitingSince: string | null;
  readonly createdAt: string;
}

export interface SubmitRegistrationInput {
  readonly fullName: string;
  readonly phone: string;
  readonly address?: string | undefined;
  readonly latitude: number;
  readonly longitude: number;
  readonly planId?: bigint | undefined;
  readonly radiusMeters?: number | undefined;
}

export interface SubmitRegistrationResult {
  readonly lead: RegistrationLeadDto;
  readonly assignedOdp: OpticalPointDto | null;
  readonly workOrderNumber: string | null;
}

function toOdpDto(r: OpticalPointRow): OpticalPointDto {
  return {
    id: r.id.toString(),
    kode: r.kode,
    nama: r.nama,
    pointType: r.point_type,
    portCapacity: r.port_capacity,
    portUsed: r.port_used,
    portReserved: r.port_reserved,
    portFree: Math.max(0, r.port_capacity - r.port_used - r.port_reserved),
    status: r.status,
    latitude: r.latitude,
    longitude: r.longitude,
    allowNewRegistration: r.allow_new_registration,
  };
}

function toLeadDto(r: RegistrationLeadRow): RegistrationLeadDto {
  return {
    id: r.id.toString(),
    leadNumber: r.lead_number,
    fullName: r.full_name,
    phone: r.phone,
    address: r.address,
    latitude: r.latitude,
    longitude: r.longitude,
    planId: r.plan_id !== null ? r.plan_id.toString() : null,
    opticalPointId: r.optical_point_id !== null ? r.optical_point_id.toString() : null,
    odpKode: r.odp_kode ?? null,
    distanceToOdpM: r.distance_to_odp_m,
    assignStatus: r.assign_status,
    waitingSince: r.waiting_since,
    createdAt: r.created_at,
  };
}

export class RegistrationGisService {
  constructor(
    private readonly pool: Connectable<ReleasableClient>,
    private readonly mikrotikTransport?: MikroTikTransport,
  ) { }

  async listOpticalPoints(): Promise<{ data: OpticalPointDto[] }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const rows = await dao.listOpticalPoints();
      return { data: rows.map(toOdpDto) };
    });
  }

  async listLeads(): Promise<{ data: RegistrationLeadDto[] }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const rows = await dao.listLeads(30);
      return { data: rows.map(toLeadDto) };
    });
  }

  async submitSelfRegistration(input: SubmitRegistrationInput): Promise<SubmitRegistrationResult> {
    const fullName = input.fullName.trim();
    const phone = input.phone.trim();
    if (fullName === '' || !/^\+?[0-9]{8,15}$/.test(phone)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nama lengkap dan nomor telepon (8-15 digit) wajib valid',
      );
    }
    if (
      Number.isNaN(input.latitude) ||
      input.latitude < -90 ||
      input.latitude > 90 ||
      Number.isNaN(input.longitude) ||
      input.longitude < -180 ||
      input.longitude > 180
    ) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Koordinat latitude/longitude tidak valid');
    }

    const now = new Date();
    const stamp = now.toISOString().slice(0, 7).replace('-', '');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    const leadNumber = `LEAD-${stamp}-${suffix}`;

    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const candidates = await dao.findNearestAvailableOdps({
        latitude: input.latitude,
        longitude: input.longitude,
        radiusMeters: input.radiusMeters ?? 1000,
        limit: 5,
      });

      let reservedOdp: OpticalPointRow | null = null;
      let matchedDistanceM: string | null = null;

      for (const candidate of candidates) {
        const locked = await dao.lockAndReserveOdpPort(candidate.optical_point_id);
        if (locked) {
          reservedOdp = locked;
          matchedDistanceM = candidate.distance_m;
          break;
        }
      }

      const assignStatus: 'odp_assigned' | 'waiting_list' = reservedOdp
        ? 'odp_assigned'
        : 'waiting_list';

      const leadRow = await dao.insertLead({
        leadNumber,
        fullName,
        phone,
        address: input.address?.trim() || null,
        latitude: input.latitude,
        longitude: input.longitude,
        planId: input.planId ?? null,
        opticalPointId: reservedOdp ? reservedOdp.id : null,
        distanceToOdpM: matchedDistanceM,
        assignStatus,
        now,
      });

      let workOrder: WorkOrderRow | null = null;
      if (reservedOdp) {
        const woNumber = `WO-${stamp}-${suffix}`;
        workOrder = await dao.insertInstallationWorkOrder({
          workOrderNumber: woNumber,
          leadId: leadRow.id,
          notes: `Instalasi baru ${fullName} via ODP ${reservedOdp.kode} (jarak ${matchedDistanceM ?? '-'}m)`,
        });
      }

      return {
        lead: toLeadDto({ ...leadRow, odp_kode: reservedOdp?.kode ?? null }),
        assignedOdp: reservedOdp ? toOdpDto(reservedOdp) : null,
        workOrderNumber: workOrder ? workOrder.work_order_number : null,
      };
    });
  }

  async getFullTopology(): Promise<{
    servers: Array<{
      id: string;
      kode: string;
      nama: string;
      alamat: string | null;
      latitude: number;
      longitude: number;
      isOnline: boolean;
    }>;
    nodes: Array<{
      id: string;
      kode: string;
      nama: string;
      nodeType: 'ODC' | 'ODP';
      parentKode: string | null;
      oltKode: string;
      ponPort: string;
      latitude: number;
      longitude: number;
      totalPorts: number;
      usedPorts: number;
      address: string;
      status: string;
      isOnline: boolean;
      routePath: [number, number][] | null;
    }>;
    customers: Array<{
      id: string;
      customerCode: string;
      fullName: string;
      pppoeUsername: string | null;
      customerStatus: string;
      isolateStatus: string;
      opticalStatus: string;
      rxPowerDbm: string | null;
      odpId: string | null;
      odpKode: string | null;
      latitude: number | null;
      longitude: number | null;
      address: string | null;
      isOnline: boolean;
      routePath: [number, number][] | null;
    }>;
  }> {
    const graph = await withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      return dao.getTopologyGraph();
    });

    // Cek sesi PPPoE aktif dari router master MikroTik (non-blocking jika router offline)
    const activePppoeSet = new Set<string>();
    let routerOnline = false;
    if (this.mikrotikTransport) {
      try {
        const masterKode = await withTransaction(this.pool, async (client) => {
          const r = await client.query<{ kode: string }>(
            `SELECT kode FROM network_routers WHERE is_active = TRUE ORDER BY is_master DESC, id ASC LIMIT 1`,
          );
          return r.rows[0]?.kode ?? null;
        });
        if (masterKode) {
          const session = await this.mikrotikTransport.openSession(masterKode);
          try {
            const actives = await session.listPppActiveSessions();
            for (const s of actives) {
              activePppoeSet.add(s.username.toLowerCase());
            }
            routerOnline = true;
          } finally {
            await session.close();
          }
        }
      } catch {
        routerOnline = false;
      }
    }

    const servers = graph.servers.map((s) => ({
      id: s.id,
      kode: s.kode,
      nama: s.nama,
      alamat: s.alamat,
      latitude: Number(s.latitude ?? -6.3179),
      longitude: Number(s.longitude ?? 106.4115),
      isOnline: routerOnline || graph.servers.length > 0,
    }));

    const nodes = graph.nodes.map((n) => ({
      id: n.id.toString(),
      kode: n.kode,
      nama: n.nama,
      nodeType: (n.point_type.toLowerCase() === 'odc' ? 'ODC' : 'ODP') as 'ODC' | 'ODP',
      parentKode: n.parent_kode,
      oltKode: n.olt_kode ?? 'olt-01',
      ponPort: n.pon_port ?? '0/1',
      latitude: Number(n.latitude ?? 0),
      longitude: Number(n.longitude ?? 0),
      totalPorts: n.port_capacity,
      usedPorts: n.port_used,
      address: n.address ?? '-',
      status: n.status,
      isOnline: n.status === 'active',
      routePath: n.route_geojson,
    }));

    const customers = graph.customers.map((c) => {
      const pppUser = c.pppoe_username?.toLowerCase() ?? '';
      const hasActivePppoe = pppUser !== '' && activePppoeSet.has(pppUser);
      const isOnline =
        c.customer_status === 'active' &&
        c.isolate_status === 'normal' &&
        c.last_optical_status !== 'los' &&
        (activePppoeSet.size > 0 ? hasActivePppoe : c.last_optical_status === 'ok');

      return {
        id: c.id,
        customerCode: c.customer_code,
        fullName: c.full_name,
        pppoeUsername: c.pppoe_username,
        customerStatus: c.customer_status,
        isolateStatus: c.isolate_status,
        opticalStatus: c.last_optical_status,
        rxPowerDbm: c.last_rx_power_dbm,
        odpId: c.optical_point_id,
        odpKode: c.odp_kode,
        latitude: c.latitude !== null ? Number(c.latitude) : null,
        longitude: c.longitude !== null ? Number(c.longitude) : null,
        address: c.address,
        isOnline,
        routePath: c.dropcore_route_geojson,
      };
    });

    return { servers, nodes, customers };
  }

  async createNode(input: {
    kode: string;
    nama: string;
    nodeType: 'ODC' | 'ODP';
    parentKode?: string | null;
    oltKode?: string | null;
    ponPort?: string | null;
    totalPorts: number;
    latitude: number;
    longitude: number;
    address?: string | null;
    routePath?: [number, number][] | null;
  }) {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      return dao.createOpticalPoint({
        kode: input.kode,
        nama: input.nama,
        pointType: input.nodeType,
        parentKode: input.parentKode,
        oltKode: input.oltKode,
        ponPort: input.ponPort,
        portCapacity: input.totalPorts,
        latitude: input.latitude,
        longitude: input.longitude,
        address: input.address,
        routeGeojson: input.routePath,
      });
    });
  }

  async mapCustomerToOdp(input: {
    customerId: string;
    opticalPointId: string;
    latitude: number;
    longitude: number;
    routePath?: [number, number][] | null;
  }) {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      await dao.assignCustomerLocationAndOdp({
        customerId: input.customerId,
        opticalPointId: input.opticalPointId,
        latitude: input.latitude,
        longitude: input.longitude,
        dropcoreRouteGeojson: input.routePath,
      });
      return { success: true };
    });
  }

  async saveServerPop(input: {
    kode: string;
    nama: string;
    alamat?: string | null;
    latitude: number;
    longitude: number;
  }) {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      return dao.upsertServerPop(input);
    });
  }

  async updateNode(
    id: string,
    input: {
      kode: string;
      nama: string;
      nodeType: 'ODC' | 'ODP';
      parentKode?: string | null;
      oltKode?: string | null;
      ponPort?: string | null;
      totalPorts: number;
      latitude: number;
      longitude: number;
      address?: string | null;
      status?: string;
      routePath?: [number, number][] | null;
    },
  ) {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const updated = await dao.updateOpticalPoint(id, {
        kode: input.kode,
        nama: input.nama,
        pointType: input.nodeType,
        parentKode: input.parentKode,
        oltKode: input.oltKode,
        ponPort: input.ponPort,
        portCapacity: input.totalPorts,
        latitude: input.latitude,
        longitude: input.longitude,
        address: input.address,
        status: input.status,
        routeGeojson: input.routePath,
      });
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Titik ODC/ODP tidak ditemukan');
      }
      return updated;
    });
  }

  async deleteNode(id: string): Promise<{ success: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const deleted = await dao.deleteOpticalPoint(id);
      if (!deleted) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Titik ODC/ODP tidak ditemukan');
      }
      return { success: true };
    });
  }

  async deleteServerPop(id: string): Promise<{ success: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      const deleted = await dao.deleteServerPop(id);
      if (!deleted) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Server/POP tidak ditemukan');
      }
      return { success: true };
    });
  }

  async unmapCustomerFromOdp(customerId: string): Promise<{ success: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new RegistrationGisDao(client);
      await dao.unmapCustomerLocation(customerId);
      return { success: true };
    });
  }
}
