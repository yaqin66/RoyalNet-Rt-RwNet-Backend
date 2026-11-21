import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { CustomerDao, type CustomerDetailRow, type CustomerSummaryRow } from '../dao/CustomerDao.js';
import { ServicePlanDao } from '../../plans/dao/ServicePlanDao.js';
import { AgentWalletDao } from '../../agents/dao/AgentWalletDao.js';
import { hashPassword } from '../../auth/services/passwordService.js';
import type { AutoIsolirService } from '../../billing/services/AutoIsolirService.js';

export interface CustomerSummaryDto {
  readonly id: string;
  readonly publicId: string;
  readonly customerCode: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email: string | null;
  readonly pppoeUsername: string | null;
  readonly serviceType: string;
  readonly planId: string | null;
  readonly planKode: string | null;
  readonly planNama: string | null;
  readonly planPriceIdr: string;
  readonly customerStatus: string;
  readonly isolateStatus: string;
  readonly subscriptionStartDate: string | null;
  readonly subscriptionEndDate: string | null;
  readonly balanceIdr: string;
  readonly lastRxPowerDbm: string | null;
  readonly lastOpticalStatus: string;
  readonly address: string | null;
  readonly createdAt: string;
}

export interface CustomerDetailDto extends CustomerSummaryDto {
  readonly agentId: string | null;
  readonly agentKode: string | null;
  readonly routerId: string | null;
  readonly routerKode: string | null;
  readonly macAddressLocked: string | null;
  readonly macAddressLastSeen: string | null;
  readonly billingCycleDay: number | null;
  readonly promiseToPayDate: string | null;
  readonly fupStatus: string;
  readonly boostProfileName: string | null;
  readonly kelurahan: string | null;
  readonly kecamatan: string | null;
  readonly kota: string | null;
  readonly kodePos: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly routerSerialNo: string | null;
  readonly notes: string | null;
}

export interface UpdateCustomerInput {
  readonly fullName: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly planId: bigint;
  readonly pppoeUsername?: string | null;
  readonly pppoePassword?: string | null;
  readonly address?: string | null;
  readonly networkRouterId?: bigint | null;
  readonly subscriptionEndDate?: string | null;
}

export function toCustomerSummaryDto(row: CustomerSummaryRow): CustomerSummaryDto {
  return {
    id: row.id.toString(),
    publicId: row.public_id,
    customerCode: row.customer_code,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    pppoeUsername: row.pppoe_username,
    serviceType: row.service_type,
    planId: row.plan_id ? row.plan_id.toString() : null,
    planKode: row.plan_kode,
    planNama: row.plan_nama,
    planPriceIdr: row.plan_monthly_price_idr.toString(),
    customerStatus: row.customer_status,
    isolateStatus: row.isolate_status,
    subscriptionStartDate: row.subscription_start_date,
    subscriptionEndDate: row.subscription_end_date,
    balanceIdr: row.balance_idr.toString(),
    lastRxPowerDbm: row.last_rx_power_dbm,
    lastOpticalStatus: row.last_optical_status,
    address: row.address,
    createdAt: row.created_at.toISOString(),
  };
}

export function toCustomerDetailDto(row: CustomerDetailRow): CustomerDetailDto {
  return {
    ...toCustomerSummaryDto(row),
    agentId: row.agent_id ? row.agent_id.toString() : null,
    agentKode: row.agent_kode,
    routerId: row.network_router_id ? row.network_router_id.toString() : null,
    routerKode: row.router_kode,
    macAddressLocked: row.mac_address_locked,
    macAddressLastSeen: row.mac_address_last_seen,
    billingCycleDay: row.billing_cycle_day,
    promiseToPayDate: row.promise_to_pay_date,
    fupStatus: row.fup_status,
    boostProfileName: row.boost_profile_name,
    kelurahan: row.kelurahan,
    kecamatan: row.kecamatan,
    kota: row.kota,
    kodePos: row.kode_pos,
    latitude: row.latitude,
    longitude: row.longitude,
    routerSerialNo: row.router_serial_no,
    notes: row.notes,
  };
}

export interface CreateCustomerInput {
  readonly customerCode?: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly serviceType?: string;
  readonly planId: bigint;
  readonly pppoeUsername?: string | null;
  readonly pppoePassword?: string | null;
  readonly address?: string | null;
  readonly networkRouterId?: bigint | null;
  readonly agentId?: bigint | null;
  readonly subscriptionEndDate?: string | null;
}

const VALID_STATUSES = ['pending', 'prospect', 'active', 'suspended', 'terminated', 'dismantled'];

export class CustomerService {
  constructor(
    private readonly pool: Connectable<ReleasableClient>,
    private readonly autoIsolirService?: AutoIsolirService,
  ) {}

  async listCustomers(filter: {
    search?: string;
    status?: string;
    isolateStatus?: string;
    planId?: bigint;
    limit?: number;
    offset?: number;
  }): Promise<{ data: CustomerSummaryDto[]; total: number; limit: number; offset: number }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);

    return withTransaction(this.pool, async (client) => {
      const dao = new CustomerDao(client);
      const { rows, total } = await dao.list({
        search: filter.search,
        status: filter.status,
        isolateStatus: filter.isolateStatus,
        planId: filter.planId,
        limit,
        offset,
      });

      return {
        data: rows.map(toCustomerSummaryDto),
        total,
        limit,
        offset,
      };
    });
  }

  async getCustomerByPublicId(publicId: string): Promise<CustomerDetailDto> {
    return withTransaction(this.pool, async (client) => {
      const dao = new CustomerDao(client);
      const row = await dao.findByPublicId(publicId);
      if (!row) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Pelanggan tidak ditemukan`);
      }
      return toCustomerDetailDto(row);
    });
  }

  async createCustomer(
    input: CreateCustomerInput,
  ): Promise<{
    publicId: string;
    customerCode: string;
    portalPassword?: string;
    subscriptionEndDate?: string;
    isolateDate?: string;
    invoiceNumber?: string;
    agentCommissionIdr?: string;
  }> {
    const fullName = input.fullName.trim();
    if (!fullName) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nama lengkap pelanggan wajib diisi');
    }

    const phone = input.phone.trim();
    if (!/^\+?[0-9]{8,15}$/.test(phone)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Format nomor telepon tidak valid (8-15 digit angka)',
      );
    }

    const serviceType = input.serviceType ?? 'pppoe';
    if (!['pppoe', 'hotspot', 'static'].includes(serviceType)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'service_type harus pppoe, hotspot, atau static',
      );
    }

    const manualEndDate = normalizeDateInput(input.subscriptionEndDate);
    const plainPortalPassword = generatePortalPassword();
    const hashedPassword = await hashPassword(plainPortalPassword);
    const newPublicId = randomUUID();

    const {
      startDateStr,
      endDateStr,
      isolateDateStr,
      billingCycleDay,
    } = calculateInitialSubscriptionDates(new Date(), manualEndDate);

    return withTransaction(this.pool, async (client) => {
      const planDao = new ServicePlanDao(client);
      const plan = await planDao.findById(input.planId);
      if (!plan || !plan.is_active) {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          'Paket layanan yang dipilih tidak aktif atau tidak ditemukan',
        );
      }

      let customerCode = input.customerCode ? input.customerCode.trim().toUpperCase() : '';
      if (customerCode) {
        if (!/^[A-Z0-9]{4,20}$/.test(customerCode)) {
          throw new AppError(
            ERROR_CODES.VALIDATION_FAILED,
            422,
            'Format kode pelanggan harus 4-20 karakter alfanumerik',
          );
        }
      } else {
        customerCode = await generateUniqueCustomerCode(client);
      }

      const resolvedPppoeUsername =
        serviceType === 'pppoe'
          ? input.pppoeUsername?.trim() || customerCode
          : input.pppoeUsername?.trim() || null;
      const resolvedPppoePassword =
        input.pppoePassword?.trim() || resolvedPppoeUsername || customerCode;
      const mikrotikComment = `${fullName} - ${plan.nama}`;

      let targetRouterId = input.networkRouterId ?? null;
      if (!targetRouterId) {
        const masterRouterRes = await client.query<{ id: string }>(
          `SELECT id::text FROM network_routers
            WHERE is_active = TRUE
            ORDER BY is_master DESC, id ASC
            LIMIT 1`,
        );
        if (masterRouterRes.rows[0]) {
          targetRouterId = BigInt(masterRouterRes.rows[0].id);
        }
      }

      const userRes = await client.query(
        `INSERT INTO users (public_id, username, password_hash, full_name, user_role, is_active)
         VALUES ($1, $2, $3, $4, 'customer', true)
         RETURNING id`,
        [newPublicId, customerCode, hashedPassword, fullName],
      );

      const userRow = userRes.rows[0];
      if (!userRow) {
        throw new AppError(ERROR_CODES.INTERNAL, 500, 'Gagal membuat akun portal pelanggan');
      }
      const userId = BigInt(userRow.id as string | number | bigint);

      const dao = new CustomerDao(client);
      const created = await dao.insert({
        userId,
        publicId: newPublicId,
        customerCode,
        fullName,
        phone,
        email: input.email?.trim() || null,
        serviceType,
        planId: input.planId,
        planPriceIdr: plan.monthly_price_idr,
        pppoeUsername: resolvedPppoeUsername,
        address: input.address?.trim() || null,
        networkRouterId: targetRouterId,
        agentId: input.agentId ?? null,
      });

      if (!created) {
        throw new AppError(ERROR_CODES.INTERNAL, 500, 'Gagal menyimpan data pelanggan');
      }

      const customerIdBigInt = created.id;
      const customerPublicId = created.public_id;
      const generatedCode = created.customer_code;

      await client.query(
        `UPDATE customers
         SET customer_status = 'active',
             isolate_status = 'normal',
             subscription_start_date = $2::date,
             subscription_end_date = $3::date,
             billing_cycle_day = $4,
             updated_at = NOW()
         WHERE id = $1`,
        [customerIdBigInt, startDateStr, endDateStr, billingCycleDay],
      );

      const invoiceNumber = generateInvoiceNumber(startDateStr);
      const monthlyPriceIdr = BigInt(plan.monthly_price_idr);

      await client.query(
        `INSERT INTO invoices (
           invoice_number,
           customer_id,
           customer_code,
           customer_name_snapshot,
           invoice_type,
           plan_id,
           billing_period_start,
           billing_period_end,
           issue_date,
           due_date,
           plan_price_snapshot_idr,
           subtotal_idr,
           discount_idr,
           adjustment_idr,
           ppn_rate_percent,
           ppn_idr,
           total_idr,
           paid_amount_idr,
           is_prorated,
           payment_method,
           unique_code,
           unique_code_active,
           invoice_status,
           is_renewal,
           renewal_applied,
           notes
         ) VALUES (
           $1, $2, $3, $4, 'monthly', $5,
           $6::date, $7::date, $6::date, $7::date,
           $8, $8, 0, 0, 0, 0, $8, 0,
           false, 'bank_transfer', NULL, false,
           'issued', false, false, $9
         )`,
        [
          invoiceNumber,
          customerIdBigInt,
          generatedCode,
          fullName,
          input.planId,
          startDateStr,
          endDateStr,
          monthlyPriceIdr.toString(),
          `Tagihan bulanan paket ${plan.nama} (${startDateStr} s/d ${endDateStr})`,
        ],
      );

      let creditedCommissionIdr: string | undefined;
      if (input.agentId) {
        const agentDao = new AgentWalletDao(client);
        const agent = await agentDao.findAgentById(input.agentId);
        if (!agent || !agent.is_active || agent.status !== 'active') {
          throw new AppError(
            ERROR_CODES.VALIDATION_FAILED,
            422,
            'Mitra agen yang dipilih tidak aktif atau tidak ditemukan',
          );
        }

        const wallet = await agentDao.lockWalletByAgentId(input.agentId);
        if (wallet) {
          const registrationFeeIdr =
            agent.komisi_onetime_idr > 0n ? agent.komisi_onetime_idr : 5000n;
          const nextAvailable = wallet.available_balance_idr + registrationFeeIdr;
          const nextLifetime = wallet.lifetime_earned_idr + registrationFeeIdr;
          const now = new Date();

          await agentDao.updateWalletBalances({
            walletId: wallet.id,
            availableBalanceIdr: nextAvailable,
            heldBalanceIdr: wallet.held_balance_idr,
            lifetimeEarnedIdr: nextLifetime,
            now,
          });

          await agentDao.insertWalletTransaction({
            walletId: wallet.id,
            entryType: 'commission_earned',
            balanceEffect: 'credit',
            amountIdr: registrationFeeIdr,
            balanceAfterIdr: nextAvailable,
            heldAfterIdr: wallet.held_balance_idr,
            referenceNo: `REG-${generatedCode}`,
            description: `Komisi pendaftaran pelanggan baru: ${fullName} (${generatedCode})`,
            now,
          });

          creditedCommissionIdr = registrationFeeIdr.toString();

          if (agent.phone && /^\+?[0-9]{8,15}$/.test(agent.phone.trim())) {
            const agentWaDedupeKey = `notif:agent-comm:${agent.id}:${customerIdBigInt}`;
            await client.query(
              `INSERT INTO outbox_events (
                 aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
               ) VALUES (
                 'agent', $1, 'notif.agent_commission', 'whatsapp', $2, $3::jsonb
               )
               ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
              [
                agent.id,
                agentWaDedupeKey,
                JSON.stringify({
                  agentId: agent.id.toString(),
                  recipientPhone: agent.phone.trim(),
                  recipientName: agent.nama_pemilik,
                  agentBusinessName: agent.nama_usaha,
                  agentCode: agent.kode_agen,
                  customerName: fullName,
                  customerCode: generatedCode,
                  planName: plan.nama,
                  commissionAmountIdr: registrationFeeIdr.toString(),
                  availableBalanceIdr: nextAvailable.toString(),
                }),
              ],
            );
          }
        }
      }

      if (resolvedPppoeUsername && targetRouterId) {
        const dedupeKey = `provision:${customerIdBigInt}:${startDateStr}`;
        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
           ) VALUES (
             'customer', $1, 'network.provision.requested', 'network', $2, $3::jsonb
           )
           ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
          [
            customerIdBigInt,
            dedupeKey,
            JSON.stringify({
              customerId: customerIdBigInt.toString(),
              actionType: 'provision',
              pppoeUsername: resolvedPppoeUsername,
              pppoePassword: resolvedPppoePassword,
              comment: mikrotikComment,
              trigger: 'customer_created',
            }),
          ],
        );
      }

      const waDedupeKey = `notif:welcome:${customerIdBigInt}`;
      await client.query(
        `INSERT INTO outbox_events (
           aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
         ) VALUES (
           'customer', $1, 'notif.welcome_customer', 'whatsapp', $2, $3::jsonb
         )
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
        [
          customerIdBigInt,
          waDedupeKey,
          JSON.stringify({
            customerId: customerIdBigInt.toString(),
            recipientPhone: phone,
            recipientName: fullName,
            customerCode: generatedCode,
            portalPassword: plainPortalPassword,
            planName: plan.nama,
            subscriptionStartDate: startDateStr,
            subscriptionEndDate: endDateStr,
            isolateDate: isolateDateStr,
            dueDate: endDateStr,
            invoiceNumber,
            amountIdr: monthlyPriceIdr.toString(),
          }),
        ],
      );

      return {
        publicId: customerPublicId,
        customerCode: generatedCode,
        portalPassword: plainPortalPassword,
        subscriptionEndDate: endDateStr,
        isolateDate: isolateDateStr,
        invoiceNumber,
        agentCommissionIdr: creditedCommissionIdr,
      };
    });
  }

  async updateCustomerStatus(
    publicId: string,
    status: string,
  ): Promise<{ publicId: string; status: string }> {
    if (!VALID_STATUSES.includes(status)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        `Status pelanggan tidak valid. Pilihan: ${VALID_STATUSES.join(', ')}`,
      );
    }

    const result = await withTransaction(this.pool, async (client) => {
      const dao = new CustomerDao(client);
      const updated = await dao.updateStatus(publicId, status);
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Pelanggan tidak ditemukan');
      }
      const detail = await dao.findByPublicId(publicId);
      return {
        id: detail?.id ?? null,
        publicId: updated.public_id,
        status: updated.customer_status,
      };
    });

    if (result.id && status === 'active' && this.autoIsolirService) {
      await this.autoIsolirService.restoreCustomerAccess(result.id).catch(() => undefined);
    }

    return { publicId: result.publicId, status: result.status };
  }

  async updateCustomer(publicId: string, input: UpdateCustomerInput): Promise<CustomerDetailDto> {
    const fullName = input.fullName.trim();
    if (!fullName) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nama lengkap pelanggan wajib diisi');
    }

    const phone = input.phone.trim();
    if (!/^\+?[0-9]{8,15}$/.test(phone)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Format nomor telepon tidak valid (8-15 digit angka)',
      );
    }

    const manualEndDate = normalizeDateInput(input.subscriptionEndDate);

    return withTransaction(this.pool, async (client) => {
      const planDao = new ServicePlanDao(client);
      const plan = await planDao.findById(input.planId);
      if (!plan || !plan.is_active) {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          'Paket layanan yang dipilih tidak aktif atau tidak ditemukan',
        );
      }

      const dao = new CustomerDao(client);
      const existing = await dao.findByPublicId(publicId);
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Pelanggan tidak ditemukan');
      }

      const lockedUsername = existing.pppoe_username?.trim() || existing.customer_code;
      const nextRouterId = input.networkRouterId ?? null;
      const mikrotikComment = `${fullName} - ${plan.nama}`;

      const updated = await dao.updateByPublicId(publicId, {
        fullName,
        phone,
        email: input.email?.trim() || null,
        planId: input.planId,
        planPriceIdr: plan.monthly_price_idr,
        pppoeUsername: lockedUsername,
        address: input.address?.trim() || null,
        networkRouterId: nextRouterId,
        subscriptionEndDate: manualEndDate,
      });

      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Pelanggan tidak ditemukan');
      }

      if (lockedUsername && nextRouterId) {
        const dedupeKey = `provision:${updated.id}:${Date.now()}`;
        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
           ) VALUES (
             'customer', $1, 'network.provision.requested', 'network', $2, $3::jsonb
           )
           ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
          [
            updated.id,
            dedupeKey,
            JSON.stringify({
              customerId: updated.id.toString(),
              actionType: 'provision',
              pppoeUsername: lockedUsername,
              pppoePassword: lockedUsername,
              comment: mikrotikComment,
              trigger: 'customer_updated',
            }),
          ],
        );
      }

      const detail = await dao.findByPublicId(publicId);
      return toCustomerDetailDto(detail!);
    });
  }

  async deleteCustomer(publicId: string): Promise<{ success: boolean; message: string }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new CustomerDao(client);
      const deleted = await dao.softDeleteByPublicId(publicId);
      if (!deleted) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Pelanggan tidak ditemukan');
      }

      if (deleted.pppoe_username && deleted.network_router_id) {
        const dedupeKey = `deprovision:${deleted.id}:${Date.now()}`;
        await client.query(
          `INSERT INTO outbox_events (
             aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
           ) VALUES (
             'customer', $1, 'network.deprovision.requested', 'network', $2, $3::jsonb
           )
           ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
          [
            deleted.id,
            dedupeKey,
            JSON.stringify({
              customerId: deleted.id.toString(),
              pppoeUsername: deleted.pppoe_username,
              networkRouterId: deleted.network_router_id.toString(),
              actionType: 'deprovision',
              trigger: 'customer_deleted',
            }),
          ],
        );
      }

      return {
        success: true,
        message: `Pelanggan ${deleted.customer_code} berhasil dihapus`,
      };
    });
  }
}

function normalizeDateInput(raw?: string | null): string | null {
  if (!raw || raw.trim() === '') return null;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_FAILED,
      422,
      'Format tanggal masa aktif harus YYYY-MM-DD',
    );
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Tanggal masa aktif tidak valid');
  }
  return trimmed;
}

function calculateInitialSubscriptionDates(
  now: Date = new Date(),
  manualEndDateStr?: string | null,
): {
  startDateStr: string;
  endDateStr: string;
  isolateDateStr: string;
  billingCycleDay: number;
} {
  const jakartaDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

  const formatUtcDate = (d: Date): string => d.toISOString().slice(0, 10);

  if (manualEndDateStr) {
    const [ey, em, ed] = manualEndDateStr.split('-').map(Number);
    const isolateUtc = new Date(Date.UTC(ey!, em! - 1, ed! + 1));
    return {
      startDateStr: jakartaDateStr,
      endDateStr: manualEndDateStr,
      isolateDateStr: formatUtcDate(isolateUtc),
      billingCycleDay: ed!,
    };
  }

  const [yStr, mStr, dStr] = jakartaDateStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  const targetMonthIndex = month;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = (targetMonthIndex % 12) + 1;
  const maxDaysInTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDaysInTargetMonth);

  const endDateUtc = new Date(Date.UTC(targetYear, normalizedMonth - 1, targetDay));
  const isolateDateUtc = new Date(Date.UTC(targetYear, normalizedMonth - 1, targetDay + 1));

  return {
    startDateStr: jakartaDateStr,
    endDateStr: formatUtcDate(endDateUtc),
    isolateDateStr: formatUtcDate(isolateDateUtc),
    billingCycleDay: day,
  };
}

async function generateUniqueCustomerCode(client: ReleasableClient): Promise<string> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const candidate = String(randomInt(10_000_000, 100_000_000));
    const dupCheck = await client.query(
      `SELECT 1 FROM customers WHERE customer_code = $1 LIMIT 1`,
      [candidate],
    );
    if (dupCheck.rowCount === 0) {
      return candidate;
    }
  }
  return String(Date.now()).slice(-8);
}

function generateInvoiceNumber(dateStr: string): string {
  const compactDate = dateStr.replace(/-/g, '');
  const suffix = randomBytes(3).toString('hex').toUpperCase();
  return `INV-${compactDate}-${suffix}`;
}

function generatePortalPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ123456789';
  return Array.from({ length: 8 }, () => chars[randomInt(0, chars.length)]).join('');
}