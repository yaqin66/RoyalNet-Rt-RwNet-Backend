import { randomBytes, randomUUID } from 'node:crypto';

import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { Logger } from '../../../core/logger.js';
import type { AuthConfig } from '../../auth/config/authConfig.js';
import { signJwt } from '../../auth/services/jwtService.js';
import { verifyPassword } from '../../auth/services/passwordService.js';
import {
  PortalDao,
  type PortalAccountRow,
  type PortalInvoiceRow,
  type PortalOutstandingRow,
  type PortalProfileRow,
  type PortalTicketRow,
} from '../dao/PortalDao.js';

export const PORTAL_PERMISSION = 'portal:self';

export interface PortalServiceDeps {
  readonly pool: Connectable<ReleasableClient>;
  readonly authConfig: AuthConfig;
  readonly logger: Logger;
  readonly graceDays: number;
  readonly now?: () => Date;
}

export interface PortalLoginInput {
  readonly customerCode: string;
  readonly password: string;
  readonly clientIp: string | null;
  readonly userAgent: string | null;
  readonly requestId: string | null;
}

export interface PortalProfileDto {
  readonly customerCode: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email: string | null;
  readonly address: string | null;
  readonly serviceType: string;
  readonly pppoeUsername: string | null;
  readonly planName: string | null;
  readonly planSpeedDownKbps: number | null;
  readonly planSpeedUpKbps: number | null;
  readonly planMonthlyPriceIdr: number;
  readonly customerStatus: string;
  readonly isolateStatus: string;
  readonly isolatedAt: string | null;
  readonly subscriptionStartDate: string | null;
  readonly subscriptionEndDate: string | null;
  readonly billingCycleDay: number | null;
  readonly balanceIdr: number;
}

export interface PortalGraceDto {
  readonly subscriptionEndDate: string | null;
  readonly dueDate: string | null;
  readonly graceUntil: string | null;
  readonly daysRemaining: number | null;
  readonly state: 'active' | 'grace' | 'overdue' | 'isolated' | 'unknown';
  readonly inPromisePeriod: boolean;
  readonly promiseUntil: string | null;
  readonly outstandingIdr: number;
  readonly openInvoiceCount: number;
}

export interface PortalLoginResult {
  readonly accessToken: string;
  readonly accessTokenExpiresIn: number;
  readonly profile: PortalProfileDto;
}

export interface PortalInvoiceDto {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly invoiceType: string;
  readonly invoiceStatus: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly totalIdr: number;
  readonly paidAmountIdr: number;
  readonly outstandingIdr: number;
  readonly uniqueCode: number | null;
  readonly vaNumber: string | null;
  readonly paymentMethod: string | null;
  readonly paidAt: string | null;
}

export interface PortalUsageDto {
  readonly pppoeUsername: string | null;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly sessions: number;
  readonly windowDays: number;
}

export interface PortalTicketDto {
  readonly id: string;
  readonly ticketNumber: string;
  readonly judul: string;
  readonly deskripsi: string | null;
  readonly priority: string;
  readonly status: string;
  readonly resolutionNote: string | null;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}

export interface CreatePortalTicketInput {
  readonly judul: string;
  readonly deskripsi?: string | null;
  readonly priority?: string;
  readonly clientIp: string | null;
  readonly requestId: string | null;
}

const INVOICE_LIMIT = 50;
const TICKET_LIMIT = 30;
const USAGE_WINDOW_DAYS = 30;
const VALID_PORTAL_PRIORITIES = new Set(['low', 'medium', 'high']);

export class PortalService {
  constructor(private readonly deps: PortalServiceDeps) {}

  async login(input: PortalLoginInput): Promise<PortalLoginResult> {
    const customerCode = input.customerCode.trim();
    const now = this.now();

    return withTransaction(this.deps.pool, async (client) => {
      const dao = new PortalDao(client);
      const account = await dao.findAccountByCustomerCode(customerCode);

      if (account === null || !account.is_active) {
        await verifyPassword(input.password, DUMMY_HASH);
        throw invalidCredentials();
      }

      if (account.locked_until !== null && account.locked_until > now) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          423,
          'Akun terkunci sementara karena percobaan login berulang',
        );
      }

      const passwordOk = await verifyPassword(input.password, account.password_hash);
      if (!passwordOk) {
        await dao.recordLoginFailure(
          account.user_id,
          this.deps.authConfig.maxFailedLogins,
          this.deps.authConfig.lockMinutes,
        );
        await dao.insertAudit({
          actorUserId: account.user_id,
          action: 'portal.login_failed',
          entity: 'customer',
          entityId: account.customer_id,
          requestId: input.requestId,
          clientIp: input.clientIp,
          afterJson: { customer_code: account.customer_code },
        });
        throw invalidCredentials();
      }

      await dao.recordLoginSuccess(account.user_id);

      const profileRow = await dao.findProfileByCustomerId(account.customer_id);
      if (profileRow === null) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Data pelanggan tidak ditemukan');
      }

      await dao.insertAudit({
        actorUserId: account.user_id,
        action: 'portal.login_success',
        entity: 'customer',
        entityId: account.customer_id,
        requestId: input.requestId,
        clientIp: input.clientIp,
        afterJson: null,
      });

      const accessToken = signJwt(
        { sub: account.public_id, role: 'customer', perms: [PORTAL_PERMISSION], jti: randomUUID() },
        this.deps.authConfig.jwtSecret,
        this.deps.authConfig.accessTokenTtlSeconds,
        Math.floor(now.getTime() / 1000),
      );

      return {
        accessToken,
        accessTokenExpiresIn: this.deps.authConfig.accessTokenTtlSeconds,
        profile: toProfileDto(profileRow),
      };
    });
  }

  async getProfile(publicId: string): Promise<PortalProfileDto> {
    const { dao, account } = await this.resolveAccount(publicId);
    const profileRow = await dao.findProfileByCustomerId(account.customer_id);
    if (profileRow === null) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Data pelanggan tidak ditemukan');
    }
    return toProfileDto(profileRow);
  }

  async getGrace(publicId: string): Promise<PortalGraceDto> {
    const { dao, account } = await this.resolveAccount(publicId);
    const profile = await dao.findProfileByCustomerId(account.customer_id);
    const outstanding = await dao.findOutstanding(account.customer_id);
    if (profile === null) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Data pelanggan tidak ditemukan');
    }
    return buildGrace(profile, outstanding, this.deps.graceDays, this.now());
  }

  async listInvoices(publicId: string): Promise<PortalInvoiceDto[]> {
    const { dao, account } = await this.resolveAccount(publicId);
    const rows = await dao.listInvoicesByCustomerId(account.customer_id, INVOICE_LIMIT);
    return rows.map(toInvoiceDto);
  }

  async getUsage(publicId: string): Promise<PortalUsageDto> {
    const { dao, account } = await this.resolveAccount(publicId);
    const profile = await dao.findProfileByCustomerId(account.customer_id);
    const username = profile?.pppoe_username ?? null;
    if (username === null) {
      return { pppoeUsername: null, bytesIn: 0, bytesOut: 0, sessions: 0, windowDays: USAGE_WINDOW_DAYS };
    }
    const usage = await dao.findUsageSummary(username, USAGE_WINDOW_DAYS);
    return {
      pppoeUsername: username,
      bytesIn: Number(usage.bytes_in),
      bytesOut: Number(usage.bytes_out),
      sessions: usage.sessions,
      windowDays: USAGE_WINDOW_DAYS,
    };
  }

  async getInvoice(publicId: string, invoiceId: bigint): Promise<PortalInvoiceDto> {
    const { dao, account } = await this.resolveAccount(publicId);
    const row = await dao.findInvoiceForCustomer(account.customer_id, invoiceId);
    if (row === null) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Tagihan tidak ditemukan');
    }
    return toInvoiceDto(row);
  }

  /** Daftar laporan gangguan pelanggan. */
  async listTickets(publicId: string): Promise<PortalTicketDto[]> {
    const { dao, account } = await this.resolveAccount(publicId);
    const rows = await dao.listTicketsByCustomerId(account.customer_id, TICKET_LIMIT);
    return rows.map(toTicketDto);
  }

  /** Pelanggan membuat laporan gangguan baru -> langsung masuk ke TicketsPage admin. */
  async createTicket(publicId: string, input: CreatePortalTicketInput): Promise<PortalTicketDto> {
    const judul = input.judul.trim();
    if (judul.length < 4 || judul.length > 160) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Judul keluhan wajib diisi (4–160 karakter)',
      );
    }

    const deskripsi = input.deskripsi?.trim() ? input.deskripsi.trim().slice(0, 1500) : null;
    const rawPriority = (input.priority ?? 'medium').toLowerCase().trim();
    const priority = VALID_PORTAL_PRIORITIES.has(rawPriority) ? rawPriority : 'medium';

    return withTransaction(this.deps.pool, async (client) => {
      const dao = new PortalDao(client);
      const account = await dao.findAccountByPublicId(publicId);
      if (account === null) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
      }

      const existing = await dao.listTicketsByCustomerId(account.customer_id, 10);
      const activeOpenCount = existing.filter(
        (t) => t.status !== 'resolved' && t.status !== 'closed',
      ).length;
      if (activeOpenCount >= 3) {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          'Anda masih memiliki 3 laporan gangguan yang sedang ditangani. Mohon tunggu hingga selesai.',
        );
      }

      const ticketNumber = generatePortalTicketNumber(this.now());
      const created = await dao.insertCustomerTicket({
        ticketNumber,
        customerId: account.customer_id,
        judul,
        deskripsi,
        priority,
      });

      await dao.insertAudit({
        actorUserId: account.user_id,
        action: 'portal.ticket_created',
        entity: 'trouble_ticket',
        entityId: created.id,
        requestId: input.requestId,
        clientIp: input.clientIp,
        afterJson: {
          ticket_number: created.ticket_number,
          judul: created.judul,
          priority: created.priority,
        },
      });

      return toTicketDto(created);
    });
  }

  private async resolveAccount(
    publicId: string,
  ): Promise<{ dao: PortalDao; account: PortalAccountRow }> {
    return withTransaction(this.deps.pool, async (client) => {
      const dao = new PortalDao(client);
      const account = await dao.findAccountByPublicId(publicId);
      if (account === null) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
      }
      return { dao, account };
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

// --- helpers ---------------------------------------------------------------

const DUMMY_HASH = `$scrypt$16384$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(
  64,
).toString('base64')}`;

function invalidCredentials(): AppError {
  return new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Kode pelanggan atau password salah');
}

function generatePortalTicketNumber(now: Date): string {
  const dateCompact = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .replace(/-/g, '');
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `TKT-${dateCompact}-${suffix}`;
}

function toDateOnly(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

function toIsoOrNull(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function toProfileDto(row: PortalProfileRow): PortalProfileDto {
  return {
    customerCode: row.customer_code,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    serviceType: row.service_type,
    pppoeUsername: row.pppoe_username,
    planName: row.plan_nama,
    planSpeedDownKbps: row.plan_speed_down_kbps,
    planSpeedUpKbps: row.plan_speed_up_kbps,
    planMonthlyPriceIdr: Number(row.plan_monthly_price_idr ?? 0),
    customerStatus: row.customer_status,
    isolateStatus: row.isolate_status,
    isolatedAt: toIsoOrNull(row.isolated_at),
    subscriptionStartDate: toDateOnly(row.subscription_start_date),
    subscriptionEndDate: toDateOnly(row.subscription_end_date),
    billingCycleDay: row.billing_cycle_day,
    balanceIdr: Number(row.balance_idr),
  };
}

function toInvoiceDto(row: PortalInvoiceRow): PortalInvoiceDto {
  return {
    id: row.id.toString(),
    invoiceNumber: row.invoice_number,
    invoiceType: row.invoice_type,
    invoiceStatus: row.invoice_status,
    issueDate: toDateOnly(row.issue_date) ?? '',
    dueDate: toDateOnly(row.due_date) ?? '',
    periodStart: toDateOnly(row.billing_period_start),
    periodEnd: toDateOnly(row.billing_period_end),
    totalIdr: Number(row.total_idr),
    paidAmountIdr: Number(row.paid_amount_idr),
    outstandingIdr: Number(row.outstanding_idr),
    uniqueCode: row.unique_code,
    vaNumber: row.va_number,
    paymentMethod: row.payment_method,
    paidAt: toIsoOrNull(row.paid_at),
  };
}

function toTicketDto(row: PortalTicketRow): PortalTicketDto {
  return {
    id: row.id.toString(),
    ticketNumber: row.ticket_number,
    judul: row.judul,
    deskripsi: row.deskripsi,
    priority: row.priority,
    status: row.status,
    resolutionNote: row.resolution_note,
    resolvedAt: toIsoOrNull(row.resolved_at),
    createdAt: row.created_at.toISOString(),
  };
}

const DAY_MS = 86_400_000;

function dayStartUtc(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function buildGrace(
  profile: PortalProfileRow,
  outstanding: PortalOutstandingRow,
  graceDays: number,
  now: Date,
): PortalGraceDto {
  const today = dayStartUtc(now);
  const dueDate = outstanding.due_date ?? profile.subscription_end_date;
  const graceUntil = dueDate === null ? null : new Date(dayStartUtc(dueDate).getTime() + graceDays * DAY_MS);
  const daysRemaining =
    graceUntil === null ? null : Math.round((graceUntil.getTime() - today.getTime()) / DAY_MS);

  const promiseUntil = profile.promise_to_pay_until;
  const inPromisePeriod = promiseUntil !== null && promiseUntil > now;

  let state: PortalGraceDto['state'];
  if (profile.isolate_status !== 'normal') {
    state = 'isolated';
  } else if (daysRemaining === null) {
    state = 'unknown';
  } else if (daysRemaining < 0) {
    state = 'overdue';
  } else if (daysRemaining <= graceDays) {
    state = 'grace';
  } else {
    state = 'active';
  }

  return {
    subscriptionEndDate: toDateOnly(profile.subscription_end_date),
    dueDate: toDateOnly(dueDate),
    graceUntil: toDateOnly(graceUntil),
    daysRemaining,
    state,
    inPromisePeriod,
    promiseUntil: toIsoOrNull(promiseUntil),
    outstandingIdr: Number(outstanding.outstanding_idr),
    openInvoiceCount: outstanding.open_invoice_count,
  };
}