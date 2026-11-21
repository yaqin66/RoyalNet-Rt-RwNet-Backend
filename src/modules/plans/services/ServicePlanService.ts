/**
 * ServicePlanService — Logika bisnis paket layanan.
 */
import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { ServicePlanDao, type ServicePlanRow } from '../dao/ServicePlanDao.js';

export interface ServicePlanDto {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly serviceType: string;
  readonly speedDownKbps: number;
  readonly speedUpKbps: number;
  readonly mikrotikProfileName: string;
  readonly monthlyPriceIdr: string;
  readonly installationFeeIdr: string;
  readonly taxRatePercent: string;
  readonly prorationPolicy: string;
  readonly minProrationDays: number;
  readonly quotaGbMonthly: number | null;
  readonly fupPolicy: string;
  readonly commissionOnetimeIdr: string;
  readonly commissionRecurringIdr: string;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export function toPlanDto(row: ServicePlanRow): ServicePlanDto {
  return {
    id: row.id.toString(),
    kode: row.kode,
    nama: row.nama,
    serviceType: row.service_type,
    speedDownKbps: row.speed_down_kbps,
    speedUpKbps: row.speed_up_kbps,
    mikrotikProfileName: row.mikrotik_profile_name,
    monthlyPriceIdr: row.monthly_price_idr.toString(),
    installationFeeIdr: row.installation_fee_idr.toString(),
    taxRatePercent: row.tax_rate_percent,
    prorationPolicy: row.proration_policy,
    minProrationDays: row.min_proration_days,
    quotaGbMonthly: row.quota_gb_monthly,
    fupPolicy: row.fup_policy,
    commissionOnetimeIdr: row.commission_onetime_idr.toString(),
    commissionRecurringIdr: row.commission_recurring_idr.toString(),
    isActive: row.is_active,
    sortOrder: row.sort_order,
  };
}

export interface CreatePlanInput {
  readonly kode: string;
  readonly nama: string;
  readonly serviceType: string;
  readonly speedDownKbps: number;
  readonly speedUpKbps: number;
  readonly mikrotikProfileName: string;
  readonly monthlyPriceIdr: bigint;
  readonly installationFeeIdr?: bigint;
  readonly taxRatePercent?: number;
  readonly sortOrder?: number;
}

export class ServicePlanService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async listPlans(filter?: { serviceType?: string; isActive?: boolean }): Promise<ServicePlanDto[]> {
    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const rows = await dao.list(filter);
      return rows.map(toPlanDto);
    });
  }

  async getPlanById(id: bigint): Promise<ServicePlanDto> {
    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const row = await dao.findById(id);
      if (!row) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Paket layanan ID ${id} tidak ditemukan`);
      }
      return toPlanDto(row);
    });
  }

  async createPlan(input: CreatePlanInput): Promise<ServicePlanDto> {
    const kode = input.kode.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(kode)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Format kode paket tidak valid (harus huruf kapital/angka/garis bawah 2-32 karakter)',
      );
    }

    if (!['pppoe', 'hotspot', 'static'].includes(input.serviceType)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'service_type harus salah satu: pppoe, hotspot, static',
      );
    }

    if (input.speedDownKbps <= 0 || input.speedUpKbps <= 0 || input.speedUpKbps > input.speedDownKbps) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Kecepatan tidak valid (speed_up harus <= speed_down dan > 0)',
      );
    }

    if (input.monthlyPriceIdr < 0n) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Harga bulanan tidak boleh negatif');
    }

    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const existing = await dao.findByKode(kode);
      if (existing) {
        throw new AppError(ERROR_CODES.CONFLICT, 409, `Paket dengan kode ${kode} sudah terdaftar`);
      }

      const created = await dao.insert({
        ...input,
        kode,
      });

      return toPlanDto(created);
    });
  }

  async setPlanActive(id: bigint, isActive: boolean): Promise<ServicePlanDto> {
    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const updated = await dao.updateActive(id, isActive);
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Paket layanan ID ${id} tidak ditemukan`);
      }
      return toPlanDto(updated);
    });
  }

  async updatePlan(
    id: bigint,
    input: {
      nama: string;
      speedDownKbps: number;
      speedUpKbps: number;
      mikrotikProfileName: string;
      monthlyPriceIdr: bigint;
      installationFeeIdr?: bigint;
      taxRatePercent?: number;
      sortOrder?: number;
    },
  ): Promise<ServicePlanDto> {
    if (input.speedDownKbps <= 0 || input.speedUpKbps <= 0) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Kecepatan download dan upload harus > 0');
    }
    if (input.speedUpKbps > input.speedDownKbps) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Kecepatan upload tidak boleh melebihi kecepatan download');
    }
    if (input.monthlyPriceIdr < 0n) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Harga bulanan tidak boleh negatif');
    }

    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const updated = await dao.update(id, input);
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Paket layanan ID ${id} tidak ditemukan`);
      }
      return toPlanDto(updated);
    });
  }

  async deletePlan(id: bigint): Promise<{ success: boolean; message: string }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new ServicePlanDao(client);
      const res = await dao.delete(id);
      if (res.hasActiveCustomers) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          409,
          'Paket tidak dapat dihapus karena masih digunakan oleh pelanggan aktif. Silakan nonaktifkan paket ini saja.',
        );
      }
      if (!res.deleted) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Paket layanan ID ${id} tidak ditemukan`);
      }
      return { success: true, message: 'Paket berhasil dihapus' };
    });
  }
}

