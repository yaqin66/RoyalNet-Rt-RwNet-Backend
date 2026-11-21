/**
 * AgentWalletService (Fase 9 — Agent Wallet, Commission, & Withdrawal)
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import {
  withTransaction,
  type Connectable,
  type ReleasableClient,
} from '../../../core/database/transaction.js';
import { hashPassword, verifyPassword } from '../../auth/services/passwordService.js';
import { signAgentAccessToken } from '../../auth/services/tokenService.js';
import {
  AgentWalletDao,
  type AgentRow,
  type AgentWalletRow,
  type AgentWithdrawalRow,
  type WalletTransactionRow,
} from '../dao/AgentWalletDao.js';

export interface AgentDto {
  readonly id: string;
  readonly publicId: string;
  readonly kodeAgen: string;
  readonly agentType: string;
  readonly namaUsaha: string;
  readonly namaPemilik: string;
  readonly phone: string | null;
  readonly komisiTipe: string;
  readonly komisiOnetimeIdr: string;
  readonly komisiRecurringIdr: string;
  readonly commissionHoldDays: number;
  readonly status: string;
  readonly availableBalanceIdr: string;
  readonly heldBalanceIdr: string;
  readonly portalPassword?: string;
}

export interface WalletTransactionDto {
  readonly id: string;
  readonly walletId: string;
  readonly entryType: string;
  readonly balanceEffect: string;
  readonly amountIdr: string;
  readonly balanceAfterIdr: string;
  readonly heldAfterIdr: string;
  readonly referenceNo: string;
  readonly description: string | null;
  readonly occurredAt: string;
}

export interface AgentWithdrawalDto {
  readonly id: string;
  readonly withdrawalNumber: string;
  readonly walletId: string;
  readonly amountIdr: string;
  readonly adminFeeIdr: string;
  readonly netAmountIdr: string;
  readonly bankName: string;
  readonly bankAccountNumber: string;
  readonly bankAccountName: string;
  readonly status: string;
  readonly requestedAt: string;
  readonly approvedAt: string | null;
  readonly transferRef: string | null;
  readonly rejectionReason: string | null;
}

function toAgentDto(
  a: AgentRow & { available_balance_idr: bigint; held_balance_idr: bigint },
  portalPassword?: string,
): AgentDto {
  return {
    id: a.id.toString(),
    publicId: a.public_id,
    kodeAgen: a.kode_agen,
    agentType: a.agent_type,
    namaUsaha: a.nama_usaha,
    namaPemilik: a.nama_pemilik,
    phone: a.phone ?? null,
    komisiTipe: a.komisi_tipe,
    komisiOnetimeIdr: a.komisi_onetime_idr.toString(),
    komisiRecurringIdr: a.komisi_recurring_idr.toString(),
    commissionHoldDays: a.commission_hold_days,
    status: a.status,
    availableBalanceIdr: a.available_balance_idr.toString(),
    heldBalanceIdr: a.held_balance_idr.toString(),
    ...(portalPassword ? { portalPassword } : {}),
  };
}

function toTxnDto(t: WalletTransactionRow): WalletTransactionDto {
  return {
    id: t.id.toString(),
    walletId: t.wallet_id.toString(),
    entryType: t.entry_type,
    balanceEffect: t.balance_effect,
    amountIdr: t.amount_idr.toString(),
    balanceAfterIdr: t.balance_after_idr.toString(),
    heldAfterIdr: t.held_after_idr.toString(),
    referenceNo: t.reference_no,
    description: t.description,
    occurredAt: t.occurred_at,
  };
}

function toWdDto(w: AgentWithdrawalRow): AgentWithdrawalDto {
  return {
    id: w.id.toString(),
    withdrawalNumber: w.withdrawal_number,
    walletId: w.wallet_id.toString(),
    amountIdr: w.amount_idr.toString(),
    adminFeeIdr: w.admin_fee_idr.toString(),
    netAmountIdr: w.net_amount_idr.toString(),
    bankName: w.bank_name,
    bankAccountNumber: w.bank_account_number,
    bankAccountName: w.bank_account_name,
    status: w.withdrawal_status,
    requestedAt: w.requested_at,
    approvedAt: w.approved_at,
    transferRef: w.transfer_ref,
    rejectionReason: w.rejection_reason,
  };
}

export class AgentWalletService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async listAgents(): Promise<{ data: AgentDto[] }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const rows = await dao.listAgents();
      return { data: rows.map((r) => toAgentDto(r)) };
    });
  }

  async createAgent(input: {
    namaUsaha: string;
    namaPemilik: string;
    phone: string;
    alamat?: string;
    agentType?: string;
    komisiOnetimeIdr?: bigint;
    komisiRecurringIdr?: bigint;
  }): Promise<AgentDto> {
    const namaUsaha = input.namaUsaha.trim();
    const namaPemilik = input.namaPemilik.trim();
    const phone = input.phone.trim();

    if (!namaUsaha || !namaPemilik || !phone) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nama usaha, nama pemilik, dan nomor WhatsApp/HP mitra agen wajib diisi',
      );
    }

    if (!/^\+?[0-9]{8,15}$/.test(phone)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Format nomor telepon mitra agen tidak valid (8-15 digit angka)',
      );
    }

    const kodeAgen = `AGN${randomInt(10000, 99999)}`;
    const publicId = randomUUID();
    const plainPortalPassword = `agen${randomInt(1000, 9999)}`;
    const passwordHash = await hashPassword(plainPortalPassword);
    const komisiOnetimeIdr = input.komisiOnetimeIdr ?? 5000n;
    const komisiRecurringIdr = input.komisiRecurringIdr ?? 0n;

    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const created = await dao.createAgentWithWallet({
        publicId,
        kodeAgen,
        passwordHash,
        agentType: input.agentType?.trim() || 'reseller',
        namaUsaha,
        namaPemilik,
        phone,
        alamat: input.alamat?.trim() || null,
        komisiOnetimeIdr,
        komisiRecurringIdr,
      });
      return toAgentDto(created, plainPortalPassword);
    });
  }

  async updateAgent(
    agentId: bigint,
    input: {
      namaUsaha: string;
      namaPemilik: string;
      phone: string;
      alamat?: string;
      komisiOnetimeIdr?: bigint;
      komisiRecurringIdr?: bigint;
      status?: string;
    },
  ): Promise<AgentDto> {
    const namaUsaha = input.namaUsaha.trim();
    const namaPemilik = input.namaPemilik.trim();
    const phone = input.phone.trim();

    if (!namaUsaha || !namaPemilik || !phone) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nama usaha, nama pemilik, dan nomor WhatsApp/HP mitra agen wajib diisi',
      );
    }

    if (!/^\+?[0-9]{8,15}$/.test(phone)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Format nomor telepon mitra agen tidak valid (8-15 digit angka)',
      );
    }

    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const updated = await dao.updateAgent(agentId, {
        namaUsaha,
        namaPemilik,
        phone,
        alamat: input.alamat?.trim() || null,
        komisiOnetimeIdr: input.komisiOnetimeIdr ?? 5000n,
        komisiRecurringIdr: input.komisiRecurringIdr,
        status: input.status ?? 'active',
      });
      if (!updated) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Mitra agen tidak ditemukan');
      }
      return toAgentDto(updated);
    });
  }

  async deleteAgent(agentId: bigint): Promise<{ success: boolean; message: string }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wallet = await dao.lockWalletByAgentId(agentId);
      if (wallet && (wallet.available_balance_idr > 0n || wallet.held_balance_idr > 0n)) {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          `Mitra agen tidak dapat dihapus karena masih memiliki saldo Rp ${(
            wallet.available_balance_idr + wallet.held_balance_idr
          ).toLocaleString('id-ID')}. Selesaikan penarikan saldo terlebih dahulu.`,
        );
      }

      const deleted = await dao.softDeleteAgent(agentId);
      if (!deleted) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Mitra agen tidak ditemukan');
      }

      return {
        success: true,
        message: `Mitra agen ${deleted.nama_usaha} (${deleted.kode_agen}) berhasil dihapus`,
      };
    });
  }

  async resetAgentPassword(agentId: bigint): Promise<{ kodeAgen: string; newPassword: string }> {
    const newPassword = `agen${randomInt(1000, 9999)}`;
    const passwordHash = await hashPassword(newPassword);

    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const agent = await dao.findAgentById(agentId);
      if (!agent) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Mitra agen tidak ditemukan');
      }
      await client.query(
        `UPDATE users
            SET password_hash  = $2,
                record_version = record_version + 1,
                updated_at     = now()
          WHERE id = $1`,
        [agent.user_id, passwordHash],
      );
      return { kodeAgen: agent.kode_agen, newPassword };
    });
  }

  async loginAgentPortal(kodeAgen: string, password: string): Promise<{
    accessToken: string;
    accessTokenExpiresIn: number;
    profile: {
      agentId: string;
      kodeAgen: string;
      namaUsaha: string;
      namaPemilik: string;
      phone: string | null;
      komisiOnetimeIdr: string;
      status: string;
    };
  }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const account = await dao.findAgentAccountByKode(kodeAgen.trim());
      if (!account || !account.is_active || account.status !== 'active') {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Kode Agen atau password salah');
      }

      const valid = await verifyPassword(password, account.password_hash);
      if (!valid) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Kode Agen atau password salah');
      }

      const token = signAgentAccessToken({
        sub: account.public_id,
        role: 'agent',
        username: account.kode_agen,
      });

      return {
        accessToken: token.token,
        accessTokenExpiresIn: token.expiresInSeconds,
        profile: {
          agentId: account.agent_id.toString(),
          kodeAgen: account.kode_agen,
          namaUsaha: account.nama_usaha,
          namaPemilik: account.nama_pemilik,
          phone: account.phone,
          komisiOnetimeIdr: account.komisi_onetime_idr.toString(),
          status: account.status,
        },
      };
    });
  }

  async getAgentPortalOverview(publicId: string) {
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const account = await dao.findAgentAccountByPublicId(publicId);
      if (!account) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Akun mitra agen tidak ditemukan');
      }
      const wallet = await dao.lockWalletByAgentId(account.agent_id);
      if (!wallet) {
        throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 404, 'Dompet agen tidak ditemukan');
      }

      const [transactions, customers, withdrawals] = await Promise.all([
        dao.listWalletTransactions(wallet.id, 50),
        dao.listAgentCustomers(account.agent_id, 50),
        dao.listAgentWithdrawals(wallet.id, 30),
      ]);

      return {
        profile: {
          agentId: account.agent_id.toString(),
          kodeAgen: account.kode_agen,
          namaUsaha: account.nama_usaha,
          namaPemilik: account.nama_pemilik,
          phone: account.phone,
          komisiOnetimeIdr: account.komisi_onetime_idr.toString(),
          status: account.status,
        },
        wallet: {
          id: wallet.id.toString(),
          availableBalanceIdr: wallet.available_balance_idr.toString(),
          heldBalanceIdr: wallet.held_balance_idr.toString(),
          withdrawnTotalIdr: wallet.withdrawn_total_idr.toString(),
          lifetimeEarnedIdr: wallet.lifetime_earned_idr.toString(),
        },
        transactions: transactions.map(toTxnDto),
        customers: customers.map((c) => ({
          id: c.id.toString(),
          customerCode: c.customer_code,
          fullName: c.full_name,
          phone: c.phone,
          planName: c.plan_nama,
          status: c.customer_status,
          createdAt: c.created_at,
        })),
        withdrawals: withdrawals.map(toWdDto),
      };
    });
  }

  async getWalletDetails(agentId: bigint): Promise<{
    wallet: AgentWalletRow;
    transactions: WalletTransactionDto[];
  }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wallet = await dao.lockWalletByAgentId(agentId);
      if (!wallet) {
        throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 404, 'Wallet agen tidak ditemukan');
      }
      const txns = await dao.listWalletTransactions(wallet.id, 50);
      return { wallet, transactions: txns.map(toTxnDto) };
    });
  }

  async releaseMatureCommissions(
    agentId: bigint,
    customNow?: Date,
  ): Promise<{ releasedCount: number; totalReleasedIdr: string }> {
    const now = customNow ?? new Date();

    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wallet = await dao.lockWalletByAgentId(agentId);
      if (!wallet) {
        throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 404, 'Wallet agen tidak ditemukan');
      }

      const mature = await dao.findMatureHeldCommissions(agentId, now);
      if (mature.length === 0) {
        return { releasedCount: 0, totalReleasedIdr: '0' };
      }

      let totalReleased = 0n;
      let curAvailable = wallet.available_balance_idr;
      let curHeld = wallet.held_balance_idr;

      for (const item of mature) {
        const amt = item.amount_idr > curHeld ? curHeld : item.amount_idr;
        if (amt > 0n) {
          curHeld -= amt;
          curAvailable += amt;
          totalReleased += amt;

          await dao.markCommissionReleased(item.id);

          await dao.insertWalletTransaction({
            walletId: wallet.id,
            entryType: 'commission_released',
            balanceEffect: 'credit',
            amountIdr: amt,
            balanceAfterIdr: curAvailable,
            heldAfterIdr: curHeld,
            commissionLogId: item.id,
            invoiceId: item.invoice_id,
            referenceNo: `REL-${item.commission_ref}`,
            description: `Pelepasan komisi ${item.commission_type} (hold selesai)`,
            now,
          });
        }
      }

      await dao.updateWalletBalances({
        walletId: wallet.id,
        availableBalanceIdr: curAvailable,
        heldBalanceIdr: curHeld,
        now,
      });

      return {
        releasedCount: mature.length,
        totalReleasedIdr: totalReleased.toString(),
      };
    });
  }

  async requestWithdrawal(input: {
    agentId: bigint;
    amountIdr: bigint;
    adminFeeIdr?: bigint | undefined;
    bankName: string;
    bankAccountNumber: string;
    bankAccountName: string;
  }): Promise<AgentWithdrawalDto> {
    if (input.amountIdr <= 0n) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nominal penarikan harus > 0');
    }
    const adminFeeIdr = input.adminFeeIdr ?? 0n;
    if (input.amountIdr <= adminFeeIdr) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nominal penarikan harus lebih besar dari biaya admin',
      );
    }

    const now = new Date();
    const stamp = now.toISOString().slice(0, 7).replace('-', '');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    const withdrawalNumber = `WD-${stamp}-${suffix}`;

    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wallet = await dao.lockWalletByAgentId(input.agentId);
      if (!wallet) {
        throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 404, 'Wallet agen tidak ditemukan');
      }

      if (wallet.available_balance_idr < input.amountIdr) {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          `Saldo tidak mencukupi (Tersedia: Rp ${wallet.available_balance_idr}, Diminta: Rp ${input.amountIdr})`,
        );
      }

      const balanceAfter = wallet.available_balance_idr - input.amountIdr;
      const withdrawnAfter = wallet.withdrawn_total_idr + input.amountIdr;

      await dao.updateWalletBalances({
        walletId: wallet.id,
        availableBalanceIdr: balanceAfter,
        heldBalanceIdr: wallet.held_balance_idr,
        withdrawnTotalIdr: withdrawnAfter,
        now,
      });

      await dao.insertWalletTransaction({
        walletId: wallet.id,
        entryType: 'withdrawal',
        balanceEffect: 'debit',
        amountIdr: input.amountIdr,
        balanceAfterIdr: balanceAfter,
        heldAfterIdr: wallet.held_balance_idr,
        referenceNo: `WTX-${withdrawalNumber}`,
        description: `Penarikan saldo ke ${input.bankName} ${input.bankAccountNumber} a.n ${input.bankAccountName}`,
        now,
      });

      const wd = await dao.insertWithdrawal({
        withdrawalNumber,
        walletId: wallet.id,
        amountIdr: input.amountIdr,
        adminFeeIdr,
        bankName: input.bankName.trim(),
        bankAccountNumber: input.bankAccountNumber.trim(),
        bankAccountName: input.bankAccountName.trim(),
        now,
      });

      return toWdDto(wd);
    });
  }

  async approveWithdrawal(
    withdrawalId: bigint,
    transferRef: string,
  ): Promise<AgentWithdrawalDto> {
    const now = new Date();
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wd = await dao.findWithdrawalById(withdrawalId);
      if (!wd) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Permohonan penarikan tidak ditemukan');
      }
      if (wd.withdrawal_status !== 'requested' && wd.withdrawal_status !== 'approved') {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          `Penarikan dengan status ${wd.withdrawal_status} tidak dapat disetujui`,
        );
      }

      await dao.markWithdrawalPaid({
        withdrawalId,
        transferRef: transferRef.trim(),
        now,
      });

      const updated = await dao.findWithdrawalById(withdrawalId);
      return toWdDto(updated!);
    });
  }

  async rejectWithdrawal(
    withdrawalId: bigint,
    reason: string,
  ): Promise<AgentWithdrawalDto> {
    const now = new Date();
    return withTransaction(this.pool, async (client) => {
      const dao = new AgentWalletDao(client);
      const wd = await dao.findWithdrawalById(withdrawalId);
      if (!wd) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Permohonan penarikan tidak ditemukan');
      }
      if (wd.withdrawal_status !== 'requested') {
        throw new AppError(
          ERROR_CODES.VALIDATION_FAILED,
          422,
          `Penarikan dengan status ${wd.withdrawal_status} tidak dapat ditolak`,
        );
      }

      const locked = await client.query<AgentWalletRow>(
        `SELECT id, available_balance_idr, held_balance_idr, withdrawn_total_idr
           FROM agent_wallets WHERE id = $1 FOR UPDATE`,
        [wd.wallet_id],
      );
      const wallet = locked.rows[0]!;
      const balanceAfter = BigInt(wallet.available_balance_idr) + wd.amount_idr;
      const withdrawnAfter =
        BigInt(wallet.withdrawn_total_idr) >= wd.amount_idr
          ? BigInt(wallet.withdrawn_total_idr) - wd.amount_idr
          : 0n;

      await dao.updateWalletBalances({
        walletId: wd.wallet_id,
        availableBalanceIdr: balanceAfter,
        heldBalanceIdr: BigInt(wallet.held_balance_idr),
        withdrawnTotalIdr: withdrawnAfter,
        now,
      });

      await dao.insertWalletTransaction({
        walletId: wd.wallet_id,
        entryType: 'withdrawal_refund',
        balanceEffect: 'credit',
        amountIdr: wd.amount_idr,
        balanceAfterIdr: balanceAfter,
        heldAfterIdr: BigInt(wallet.held_balance_idr),
        referenceNo: `REFUND-${wd.withdrawal_number}`,
        description: `Pengembalian dana penarikan ${wd.withdrawal_number} (Ditolak: ${reason})`,
        now,
      });

      await dao.markWithdrawalRejected({
        withdrawalId,
        reason,
        now,
      });

      const updated = await dao.findWithdrawalById(withdrawalId);
      return toWdDto(updated!);
    });
  }

  async auditWalletBalanceVsLedger(walletId: bigint): Promise<{
    walletId: string;
    storedAvailableIdr: string;
    computedAvailableIdr: string;
    isConsistent: boolean;
  }> {
    return withTransaction(this.pool, async (client) => {
      const wRes = await client.query<{ available_balance_idr: bigint }>(
        `SELECT available_balance_idr FROM agent_wallets WHERE id = $1 FOR UPDATE`,
        [walletId],
      );
      const wallet = wRes.rows[0];
      if (!wallet) {
        throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 404, 'Wallet tidak ditemukan');
      }

      const aggRes = await client.query<{ computed: bigint }>(
        `SELECT COALESCE(
           SUM(CASE WHEN balance_effect = 'credit' THEN amount_idr
                    WHEN balance_effect = 'debit'  THEN -amount_idr
                    ELSE 0 END),
           0
         ) AS computed
         FROM wallet_transactions
        WHERE wallet_id = $1`,
        [walletId],
      );
      const computed = BigInt(aggRes.rows[0]?.computed ?? 0n);
      const stored = BigInt(wallet.available_balance_idr);

      return {
        walletId: walletId.toString(),
        storedAvailableIdr: stored.toString(),
        computedAvailableIdr: computed.toString(),
        isConsistent: stored === computed,
      };
    });
  }
}