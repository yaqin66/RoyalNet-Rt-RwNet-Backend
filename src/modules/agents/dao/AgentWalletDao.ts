/**
 * AgentWalletDao (Fase 9 — Agent Wallet, Commission, & Withdrawal)
 * ---------------------------------------------------------------------------
 * Menegakkan aturan .clinerules §1:
 *  - Uang = BIGINT rupiah utuh.
 *  - `wallet_transactions` dan `commission_logs` adalah APPEND-ONLY.
 *  - Setiap mutasi saldo di `agent_wallets` WAJIB didahului `SELECT ... FOR UPDATE`
 *    dan diiringi INSERT ke `wallet_transactions` dalam SATU transaksi yang sama.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface AgentRow {
  readonly id: bigint;
  readonly public_id: string;
  readonly user_id: bigint;
  readonly kode_agen: string;
  readonly agent_type: string;
  readonly nama_usaha: string;
  readonly nama_pemilik: string;
  readonly phone: string | null;
  readonly komisi_tipe: string;
  readonly komisi_onetime_idr: bigint;
  readonly komisi_recurring_idr: bigint;
  readonly commission_hold_days: number;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_at: string;
}

export interface AgentPortalAccountRow {
  readonly user_id: bigint;
  readonly public_id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly full_name: string;
  readonly user_role: string;
  readonly is_active: boolean;
  readonly agent_id: bigint;
  readonly kode_agen: string;
  readonly nama_usaha: string;
  readonly nama_pemilik: string;
  readonly phone: string | null;
  readonly komisi_onetime_idr: bigint;
  readonly status: string;
}

export interface AgentReferredCustomerRow {
  readonly id: bigint;
  readonly customer_code: string;
  readonly full_name: string;
  readonly phone: string;
  readonly plan_nama: string | null;
  readonly customer_status: string;
  readonly created_at: string;
}

export interface AgentWalletRow {
  readonly id: bigint;
  readonly agent_id: bigint;
  readonly available_balance_idr: bigint;
  readonly held_balance_idr: bigint;
  readonly withdrawn_total_idr: bigint;
  readonly lifetime_earned_idr: bigint;
  readonly currency_code: string;
  readonly is_active: boolean;
  readonly last_activity_at: string | null;
  readonly record_version: bigint;
}

export interface WalletTransactionRow {
  readonly id: bigint;
  readonly wallet_id: bigint;
  readonly entry_type: string;
  readonly balance_effect: string;
  readonly amount_idr: bigint;
  readonly balance_after_idr: bigint;
  readonly held_after_idr: bigint;
  readonly commission_log_id: bigint | null;
  readonly invoice_id: bigint | null;
  readonly reference_no: string;
  readonly description: string | null;
  readonly occurred_at: string;
}

export interface AgentWithdrawalRow {
  readonly id: bigint;
  readonly withdrawal_number: string;
  readonly wallet_id: bigint;
  readonly amount_idr: bigint;
  readonly admin_fee_idr: bigint;
  readonly net_amount_idr: bigint;
  readonly bank_name: string;
  readonly bank_account_number: string;
  readonly bank_account_name: string;
  readonly withdrawal_status: string;
  readonly requested_at: string;
  readonly approved_at: string | null;
  readonly transfer_ref: string | null;
  readonly rejection_reason: string | null;
}

export interface CommissionLogRow {
  readonly id: bigint;
  readonly commission_ref: string;
  readonly agent_id: bigint | null;
  readonly invoice_id: bigint;
  readonly commission_type: string;
  readonly amount_idr: bigint;
  readonly hold_until: string | null;
  readonly commission_status: string;
  readonly created_at: string;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class AgentWalletDao {
  constructor(private readonly db: TxClient) {}

  async listAgents(): Promise<Array<AgentRow & { available_balance_idr: bigint; held_balance_idr: bigint }>> {
    const { rows } = await this.db.query<
      AgentRow & { available_balance_idr: bigint; held_balance_idr: bigint }
    >(
      `SELECT a.id, a.public_id, a.user_id, a.kode_agen, a.agent_type,
              a.nama_usaha, a.nama_pemilik, a.phone, a.komisi_tipe,
              a.komisi_onetime_idr, a.komisi_recurring_idr,
              a.commission_hold_days::int AS commission_hold_days,
              a.status, a.is_active,
              a.created_at::text AS created_at,
              COALESCE(w.available_balance_idr, 0) AS available_balance_idr,
              COALESCE(w.held_balance_idr, 0) AS held_balance_idr
         FROM agents a
         LEFT JOIN agent_wallets w ON w.agent_id = a.id
        WHERE a.deleted_at IS NULL
        ORDER BY a.kode_agen ASC`,
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      user_id: toBigInt(r.user_id),
      komisi_onetime_idr: toBigInt(r.komisi_onetime_idr),
      komisi_recurring_idr: toBigInt(r.komisi_recurring_idr),
      available_balance_idr: toBigInt(r.available_balance_idr),
      held_balance_idr: toBigInt(r.held_balance_idr),
    }));
  }

  async createAgentWithWallet(input: {
    publicId: string;
    kodeAgen: string;
    passwordHash: string;
    agentType?: string;
    namaUsaha: string;
    namaPemilik: string;
    phone: string;
    alamat?: string | null;
    komisiOnetimeIdr: bigint;
    komisiRecurringIdr: bigint;
  }): Promise<AgentRow & { available_balance_idr: bigint; held_balance_idr: bigint }> {
    const userRes = await this.db.query<{ id: bigint }>(
      `INSERT INTO users (public_id, username, password_hash, full_name, user_role, is_active)
       VALUES ($1, $2, $3, $4, 'agent', true)
       RETURNING id`,
      [input.publicId, input.kodeAgen, input.passwordHash, input.namaPemilik],
    );
    const userId = toBigInt(userRes.rows[0]!.id);

    const agentRes = await this.db.query<AgentRow>(
      `INSERT INTO agents (
         public_id, user_id, kode_agen, agent_type,
         nama_usaha, nama_pemilik, phone, alamat,
         komisi_tipe, komisi_onetime_idr, komisi_recurring_idr,
         commission_hold_days, status, is_active
       ) VALUES (
         $1, $2, $3, 'reseller',
         $4, $5, $6, $7,
         'hybrid', $8, $9,
         0, 'active', true
       )
       RETURNING id, public_id::text AS public_id, user_id, kode_agen, agent_type,
                 nama_usaha, nama_pemilik, phone, komisi_tipe,
                 komisi_onetime_idr, komisi_recurring_idr,
                 commission_hold_days::int AS commission_hold_days,
                 status, is_active, created_at::text AS created_at`,
      [
        input.publicId,
        userId,
        input.kodeAgen,
        input.namaUsaha,
        input.namaPemilik,
        input.phone,
        input.alamat ?? null,
        input.komisiOnetimeIdr,
        input.komisiRecurringIdr,
      ],
    );
    const agent = agentRes.rows[0]!;
    const agentId = toBigInt(agent.id);

    await this.db.query(
      `INSERT INTO agent_wallets (
         agent_id, available_balance_idr, held_balance_idr,
         withdrawn_total_idr, lifetime_earned_idr, currency_code, is_active
       ) VALUES ($1, 0, 0, 0, 0, 'IDR', true)`,
      [agentId],
    );

    return {
      ...agent,
      id: agentId,
      user_id: toBigInt(agent.user_id),
      komisi_onetime_idr: toBigInt(agent.komisi_onetime_idr),
      komisi_recurring_idr: toBigInt(agent.komisi_recurring_idr),
      available_balance_idr: 0n,
      held_balance_idr: 0n,
    };
  }

  async updateAgent(
    agentId: bigint,
    input: {
      namaUsaha: string;
      namaPemilik: string;
      phone: string;
      alamat?: string | null;
      komisiOnetimeIdr: bigint;
      komisiRecurringIdr?: bigint;
      status?: string;
    },
  ): Promise<(AgentRow & { available_balance_idr: bigint; held_balance_idr: bigint }) | null> {
    const isActive = (input.status ?? 'active') === 'active';
    const { rows } = await this.db.query<AgentRow>(
      `UPDATE agents
          SET nama_usaha           = $2,
              nama_pemilik         = $3,
              phone                = $4,
              alamat               = COALESCE($5, alamat),
              komisi_onetime_idr   = $6,
              komisi_recurring_idr = COALESCE($7, komisi_recurring_idr),
              status               = COALESCE($8, status),
              is_active            = $9,
              record_version       = record_version + 1,
              updated_at           = now()
        WHERE id = $1
          AND deleted_at IS NULL
       RETURNING id, public_id::text AS public_id, user_id, kode_agen, agent_type,
                 nama_usaha, nama_pemilik, phone, komisi_tipe,
                 komisi_onetime_idr, komisi_recurring_idr,
                 commission_hold_days::int AS commission_hold_days,
                 status, is_active, created_at::text AS created_at`,
      [
        agentId,
        input.namaUsaha,
        input.namaPemilik,
        input.phone,
        input.alamat ?? null,
        input.komisiOnetimeIdr,
        input.komisiRecurringIdr ?? null,
        input.status ?? 'active',
        isActive,
      ],
    );
    const r = rows[0];
    if (!r) return null;

    await this.db.query(
      `UPDATE users
          SET full_name      = $2,
              is_active      = $3,
              record_version = record_version + 1,
              updated_at     = now()
        WHERE id = $1`,
      [toBigInt(r.user_id), input.namaPemilik, isActive],
    );

    const wRes = await this.db.query<{
      available_balance_idr: bigint;
      held_balance_idr: bigint;
    }>(
      `SELECT COALESCE(available_balance_idr, 0) AS available_balance_idr,
              COALESCE(held_balance_idr, 0)      AS held_balance_idr
         FROM agent_wallets
        WHERE agent_id = $1`,
      [agentId],
    );

    return {
      ...r,
      id: toBigInt(r.id),
      user_id: toBigInt(r.user_id),
      komisi_onetime_idr: toBigInt(r.komisi_onetime_idr),
      komisi_recurring_idr: toBigInt(r.komisi_recurring_idr),
      available_balance_idr: toBigInt(wRes.rows[0]?.available_balance_idr ?? 0n),
      held_balance_idr: toBigInt(wRes.rows[0]?.held_balance_idr ?? 0n),
    };
  }

  async softDeleteAgent(agentId: bigint): Promise<{ kode_agen: string; nama_usaha: string } | null> {
    const { rows } = await this.db.query<{
      user_id: bigint;
      kode_agen: string;
      nama_usaha: string;
    }>(
      `UPDATE agents
          SET deleted_at     = now(),
              is_active      = false,
              status         = 'terminated',
              record_version = record_version + 1,
              updated_at     = now()
        WHERE id = $1
          AND deleted_at IS NULL
       RETURNING user_id, kode_agen, nama_usaha`,
      [agentId],
    );
    const deleted = rows[0];
    if (!deleted) return null;

    await this.db.query(
      `UPDATE users
          SET is_active      = false,
              record_version = record_version + 1,
              updated_at     = now()
        WHERE id = $1`,
      [toBigInt(deleted.user_id)],
    );

    await this.db.query(
      `UPDATE agent_wallets
          SET is_active      = false,
              record_version = record_version + 1,
              updated_at     = now()
        WHERE agent_id = $1`,
      [agentId],
    );

    return { kode_agen: deleted.kode_agen, nama_usaha: deleted.nama_usaha };
  }

  async findAgentById(agentId: bigint): Promise<AgentRow | null> {
    const { rows } = await this.db.query<AgentRow>(
      `SELECT a.id, a.public_id, a.user_id, a.kode_agen, a.agent_type,
              a.nama_usaha, a.nama_pemilik, a.phone, a.komisi_tipe,
              a.komisi_onetime_idr, a.komisi_recurring_idr,
              a.commission_hold_days::int AS commission_hold_days,
              a.status, a.is_active,
              a.created_at::text AS created_at
         FROM agents a
        WHERE a.id = $1 AND a.deleted_at IS NULL
        LIMIT 1`,
      [agentId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      user_id: toBigInt(r.user_id),
      komisi_onetime_idr: toBigInt(r.komisi_onetime_idr),
      komisi_recurring_idr: toBigInt(r.komisi_recurring_idr),
    };
  }

  async findAgentAccountByKode(kodeAgen: string): Promise<AgentPortalAccountRow | null> {
    const { rows } = await this.db.query<AgentPortalAccountRow>(
      `SELECT u.id              AS user_id,
              u.public_id::text AS public_id,
              u.username,
              u.password_hash,
              u.full_name,
              u.user_role,
              u.is_active,
              a.id              AS agent_id,
              a.kode_agen,
              a.nama_usaha,
              a.nama_pemilik,
              a.phone,
              a.komisi_onetime_idr,
              a.status
         FROM users u
         JOIN agents a ON a.user_id = u.id
        WHERE a.deleted_at IS NULL
          AND u.user_role = 'agent'
          AND lower(a.kode_agen) = lower($1)
        LIMIT 1`,
      [kodeAgen],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      user_id: toBigInt(r.user_id),
      agent_id: toBigInt(r.agent_id),
      komisi_onetime_idr: toBigInt(r.komisi_onetime_idr),
    };
  }

  async findAgentAccountByPublicId(publicId: string): Promise<AgentPortalAccountRow | null> {
    const { rows } = await this.db.query<AgentPortalAccountRow>(
      `SELECT u.id              AS user_id,
              u.public_id::text AS public_id,
              u.username,
              u.password_hash,
              u.full_name,
              u.user_role,
              u.is_active,
              a.id              AS agent_id,
              a.kode_agen,
              a.nama_usaha,
              a.nama_pemilik,
              a.phone,
              a.komisi_onetime_idr,
              a.status
         FROM users u
         JOIN agents a ON a.user_id = u.id
        WHERE a.deleted_at IS NULL
          AND u.user_role = 'agent'
          AND u.public_id = $1
        LIMIT 1`,
      [publicId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      user_id: toBigInt(r.user_id),
      agent_id: toBigInt(r.agent_id),
      komisi_onetime_idr: toBigInt(r.komisi_onetime_idr),
    };
  }

  async listAgentCustomers(agentId: bigint, limit = 50): Promise<AgentReferredCustomerRow[]> {
    const { rows } = await this.db.query<AgentReferredCustomerRow>(
      `SELECT c.id,
              c.customer_code,
              c.full_name,
              c.phone,
              p.nama AS plan_nama,
              c.customer_status,
              c.created_at::text AS created_at
         FROM customers c
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE c.agent_id = $1
          AND c.deleted_at IS NULL
        ORDER BY c.id DESC
        LIMIT $2::int`,
      [agentId, limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
    }));
  }

  async listAgentWithdrawals(walletId: bigint, limit = 30): Promise<AgentWithdrawalRow[]> {
    const { rows } = await this.db.query<AgentWithdrawalRow>(
      `SELECT id, withdrawal_number, wallet_id, amount_idr, admin_fee_idr,
              net_amount_idr, bank_name, bank_account_number, bank_account_name,
              withdrawal_status, requested_at::text AS requested_at,
              approved_at::text AS approved_at,
              transfer_ref, rejection_reason
         FROM agent_withdrawals
        WHERE wallet_id = $1
        ORDER BY id DESC
        LIMIT $2::int`,
      [walletId, limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      wallet_id: toBigInt(r.wallet_id),
      amount_idr: toBigInt(r.amount_idr),
      admin_fee_idr: toBigInt(r.admin_fee_idr),
      net_amount_idr: toBigInt(r.net_amount_idr),
    }));
  }

  async lockWalletByAgentId(agentId: bigint): Promise<AgentWalletRow | null> {
    const { rows } = await this.db.query<AgentWalletRow>(
      `SELECT id, agent_id, available_balance_idr, held_balance_idr,
              withdrawn_total_idr, lifetime_earned_idr, currency_code,
              is_active, last_activity_at::text AS last_activity_at,
              record_version
         FROM agent_wallets
        WHERE agent_id = $1
        FOR UPDATE`,
      [agentId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      agent_id: toBigInt(r.agent_id),
      available_balance_idr: toBigInt(r.available_balance_idr),
      held_balance_idr: toBigInt(r.held_balance_idr),
      withdrawn_total_idr: toBigInt(r.withdrawn_total_idr),
      lifetime_earned_idr: toBigInt(r.lifetime_earned_idr),
      record_version: toBigInt(r.record_version),
    };
  }

  async updateWalletBalances(input: {
    walletId: bigint;
    availableBalanceIdr: bigint;
    heldBalanceIdr: bigint;
    withdrawnTotalIdr?: bigint | undefined;
    lifetimeEarnedIdr?: bigint | undefined;
    now: Date;
  }): Promise<void> {
    await this.db.query(
      `UPDATE agent_wallets
          SET available_balance_idr = $2,
              held_balance_idr      = $3,
              withdrawn_total_idr   = COALESCE($4, withdrawn_total_idr),
              lifetime_earned_idr   = COALESCE($5, lifetime_earned_idr),
              last_activity_at      = $6::timestamptz,
              record_version        = record_version + 1
        WHERE id = $1`,
      [
        input.walletId,
        input.availableBalanceIdr,
        input.heldBalanceIdr,
        input.withdrawnTotalIdr ?? null,
        input.lifetimeEarnedIdr ?? null,
        input.now,
      ],
    );
  }

  async insertWalletTransaction(input: {
    walletId: bigint;
    entryType: string;
    balanceEffect: 'credit' | 'debit' | 'none';
    amountIdr: bigint;
    balanceAfterIdr: bigint;
    heldAfterIdr: bigint;
    commissionLogId?: bigint | null | undefined;
    invoiceId?: bigint | null | undefined;
    referenceNo: string;
    description: string;
    now: Date;
  }): Promise<bigint> {
    const { rows } = await this.db.query<{ id: bigint }>(
      `INSERT INTO wallet_transactions (
         wallet_id, entry_type, balance_effect, amount_idr,
         balance_after_idr, held_after_idr, commission_log_id,
         invoice_id, reference_no, description, occurred_at
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7,
         $8, $9, $10, $11::timestamptz
       )
       RETURNING id`,
      [
        input.walletId,
        input.entryType,
        input.balanceEffect,
        input.amountIdr,
        input.balanceAfterIdr,
        input.heldAfterIdr,
        input.commissionLogId ?? null,
        input.invoiceId ?? null,
        input.referenceNo,
        input.description,
        input.now,
      ],
    );
    return toBigInt(rows[0]!.id);
  }

  async listWalletTransactions(walletId: bigint, limit = 50): Promise<WalletTransactionRow[]> {
    const { rows } = await this.db.query<WalletTransactionRow>(
      `SELECT id, wallet_id, entry_type, balance_effect,
              amount_idr, balance_after_idr, held_after_idr,
              commission_log_id, invoice_id, reference_no,
              description, occurred_at::text AS occurred_at
         FROM wallet_transactions
        WHERE wallet_id = $1
        ORDER BY id DESC
        LIMIT $2::int`,
      [walletId, limit],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      wallet_id: toBigInt(r.wallet_id),
      amount_idr: toBigInt(r.amount_idr),
      balance_after_idr: toBigInt(r.balance_after_idr),
      held_after_idr: toBigInt(r.held_after_idr),
      commission_log_id: r.commission_log_id !== null ? toBigInt(r.commission_log_id) : null,
      invoice_id: r.invoice_id !== null ? toBigInt(r.invoice_id) : null,
    }));
  }

  async findMatureHeldCommissions(agentId: bigint, now: Date): Promise<CommissionLogRow[]> {
    const { rows } = await this.db.query<CommissionLogRow>(
      `SELECT id, commission_ref, agent_id, invoice_id,
              commission_type, amount_idr,
              hold_until::text AS hold_until,
              commission_status,
              created_at::text AS created_at
         FROM commission_logs
        WHERE agent_id = $1
          AND commission_status = 'held'
          AND hold_until <= $2::timestamptz
        ORDER BY id ASC
        FOR UPDATE`,
      [agentId, now],
    );
    return rows.map((r) => ({
      ...r,
      id: toBigInt(r.id),
      agent_id: r.agent_id !== null ? toBigInt(r.agent_id) : null,
      invoice_id: toBigInt(r.invoice_id),
      amount_idr: toBigInt(r.amount_idr),
    }));
  }

  async markCommissionReleased(commissionId: bigint): Promise<void> {
    await this.db.query(
      `UPDATE commission_logs
          SET commission_status = 'paid',
              paid_at           = now(),
              updated_at        = now()
        WHERE id = $1`,
      [commissionId],
    );
  }

  async insertWithdrawal(input: {
    withdrawalNumber: string;
    walletId: bigint;
    amountIdr: bigint;
    adminFeeIdr: bigint;
    bankName: string;
    bankAccountNumber: string;
    bankAccountName: string;
    now: Date;
  }): Promise<AgentWithdrawalRow> {
    const netAmountIdr = input.amountIdr - input.adminFeeIdr;
    const { rows } = await this.db.query<AgentWithdrawalRow>(
      `INSERT INTO agent_withdrawals (
         withdrawal_number, wallet_id, amount_idr, admin_fee_idr,
         net_amount_idr, bank_name, bank_account_number, bank_account_name,
         withdrawal_status, requested_at
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         'requested', $9::timestamptz
       )
       RETURNING id, withdrawal_number, wallet_id, amount_idr, admin_fee_idr,
                 net_amount_idr, bank_name, bank_account_number, bank_account_name,
                 withdrawal_status, requested_at::text AS requested_at,
                 approved_at::text AS approved_at,
                 transfer_ref, rejection_reason`,
      [
        input.withdrawalNumber,
        input.walletId,
        input.amountIdr,
        input.adminFeeIdr,
        netAmountIdr,
        input.bankName,
        input.bankAccountNumber,
        input.bankAccountName,
        input.now,
      ],
    );
    const r = rows[0]!;
    return {
      ...r,
      id: toBigInt(r.id),
      wallet_id: toBigInt(r.wallet_id),
      amount_idr: toBigInt(r.amount_idr),
      admin_fee_idr: toBigInt(r.admin_fee_idr),
      net_amount_idr: toBigInt(r.net_amount_idr),
    };
  }

  async findWithdrawalById(withdrawalId: bigint): Promise<AgentWithdrawalRow | null> {
    const { rows } = await this.db.query<AgentWithdrawalRow>(
      `SELECT id, withdrawal_number, wallet_id, amount_idr, admin_fee_idr,
              net_amount_idr, bank_name, bank_account_number, bank_account_name,
              withdrawal_status, requested_at::text AS requested_at,
              approved_at::text AS approved_at,
              transfer_ref, rejection_reason
         FROM agent_withdrawals
        WHERE id = $1
        FOR UPDATE`,
      [withdrawalId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...r,
      id: toBigInt(r.id),
      wallet_id: toBigInt(r.wallet_id),
      amount_idr: toBigInt(r.amount_idr),
      admin_fee_idr: toBigInt(r.admin_fee_idr),
      net_amount_idr: toBigInt(r.net_amount_idr),
    };
  }

  async markWithdrawalPaid(input: {
    withdrawalId: bigint;
    transferRef: string;
    now: Date;
  }): Promise<void> {
    await this.db.query(
      `UPDATE agent_withdrawals
          SET withdrawal_status = 'paid',
              transfer_ref      = $2,
              approved_at       = $3::timestamptz,
              paid_at           = $3::timestamptz,
              record_version    = record_version + 1
        WHERE id = $1`,
      [input.withdrawalId, input.transferRef, input.now],
    );
  }

  async markWithdrawalRejected(input: {
    withdrawalId: bigint;
    reason: string;
    now: Date;
  }): Promise<void> {
    await this.db.query(
      `UPDATE agent_withdrawals
          SET withdrawal_status = 'rejected',
              rejection_reason  = $2,
              rejected_at       = $3::timestamptz,
              record_version    = record_version + 1
        WHERE id = $1`,
      [input.withdrawalId, input.reason.slice(0, 160), input.now],
    );
  }
}