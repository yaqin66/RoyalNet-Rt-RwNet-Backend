import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AppError } from '../../src/core/errors/AppError.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import { AgentWalletService } from '../../src/modules/agents/services/AgentWalletService.js';

describe('Fase 9 — Agent Wallet, Commission Hold/Release & Withdrawal', () => {
  it('releaseMatureCommissions memindahkan saldo dari held ke available & mencatat ledger credit', async () => {
    let curAvailable = 0n;
    let curHeld = 25000n;
    let ledgerInserted = false;

    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string, values: readonly unknown[] = []) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM agent_wallets') && text.includes('FOR UPDATE')) {
              return {
                rows: [{
                  id: 10n,
                  agent_id: 1n,
                  available_balance_idr: curAvailable,
                  held_balance_idr: curHeld,
                  withdrawn_total_idr: 0n,
                  lifetime_earned_idr: 25000n,
                  currency_code: 'IDR',
                  is_active: true,
                  last_activity_at: null,
                  record_version: 0n,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('FROM commission_logs') && text.includes("commission_status = 'held'")) {
              return {
                rows: [{
                  id: 91n,
                  commission_ref: 'COM-TEST-01',
                  agent_id: 1n,
                  invoice_id: 501n,
                  commission_type: 'recurring',
                  amount_idr: 25000n,
                  hold_until: '2026-11-10T00:00:00Z',
                  commission_status: 'held',
                  created_at: '2026-11-03T00:00:00Z',
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('UPDATE commission_logs') && text.includes("SET commission_status = 'paid'")) {
              return { rows: [], rowCount: 1 };
            }
            if (text.includes('INSERT INTO wallet_transactions')) {
              ledgerInserted = true;
              return { rows: [{ id: 801n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('UPDATE agent_wallets') && text.includes('SET available_balance_idr = $2')) {
              curAvailable = BigInt(values[1] as bigint);
              curHeld = BigInt(values[2] as bigint);
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const service = new AgentWalletService(pool);
    const res = await service.releaseMatureCommissions(1n, new Date('2026-11-11T00:00:00Z'));

    assert.equal(res.releasedCount, 1);
    assert.equal(res.totalReleasedIdr, '25000');
    assert.equal(curAvailable, 25000n);
    assert.equal(curHeld, 0n);
    assert.equal(ledgerInserted, true);
  });

  it('requestWithdrawal: menolak penarikan bila saldo available kurang (422)', async () => {
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM agent_wallets') && text.includes('FOR UPDATE')) {
              return {
                rows: [{
                  id: 10n,
                  agent_id: 1n,
                  available_balance_idr: 10000n,
                  held_balance_idr: 0n,
                  withdrawn_total_idr: 0n,
                  lifetime_earned_idr: 10000n,
                  currency_code: 'IDR',
                  is_active: true,
                  last_activity_at: null,
                  record_version: 0n,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const service = new AgentWalletService(pool);
    await assert.rejects(
      service.requestWithdrawal({
        agentId: 1n,
        amountIdr: 50000n,
        bankName: 'BCA',
        bankAccountNumber: '1234567890',
        bankAccountName: 'Mitra Agen',
      }),
      (err: unknown) =>
        err instanceof AppError &&
        err.httpStatus === 422 &&
        err.message.includes('Saldo tidak mencukupi'),
    );
  });

  it('requestWithdrawal sukses -> potong available, tambah withdrawn_total, catat ledger debit', async () => {
    let curAvailable = 100000n;
    let curWithdrawn = 0n;
    let debitLedgerInserted = false;

    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string, values: readonly unknown[] = []) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM agent_wallets') && text.includes('FOR UPDATE')) {
              return {
                rows: [{
                  id: 10n,
                  agent_id: 1n,
                  available_balance_idr: curAvailable,
                  held_balance_idr: 0n,
                  withdrawn_total_idr: curWithdrawn,
                  lifetime_earned_idr: 100000n,
                  currency_code: 'IDR',
                  is_active: true,
                  last_activity_at: null,
                  record_version: 0n,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('UPDATE agent_wallets') && text.includes('SET available_balance_idr = $2')) {
              curAvailable = BigInt(values[1] as bigint);
              curWithdrawn = BigInt(values[3] as bigint);
              return { rows: [], rowCount: 1 };
            }
            if (text.includes('INSERT INTO wallet_transactions')) {
              debitLedgerInserted = true;
              return { rows: [{ id: 991n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('INSERT INTO agent_withdrawals')) {
              return {
                rows: [{
                  id: 777n,
                  withdrawal_number: String(values[0]),
                  wallet_id: 10n,
                  amount_idr: 50000n,
                  admin_fee_idr: 2500n,
                  net_amount_idr: 47500n,
                  bank_name: 'BCA',
                  bank_account_number: '1234567890',
                  bank_account_name: 'Mitra Agen',
                  withdrawal_status: 'requested',
                  requested_at: '2026-11-11T00:00:00Z',
                  approved_at: null,
                  transfer_ref: null,
                  rejection_reason: null,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const service = new AgentWalletService(pool);
    const wd = await service.requestWithdrawal({
      agentId: 1n,
      amountIdr: 50000n,
      adminFeeIdr: 2500n,
      bankName: 'BCA',
      bankAccountNumber: '1234567890',
      bankAccountName: 'Mitra Agen',
    });

    assert.equal(wd.amountIdr, '50000');
    assert.equal(wd.netAmountIdr, '47500');
    assert.equal(wd.status, 'requested');
    assert.equal(curAvailable, 50000n);
    assert.equal(curWithdrawn, 50000n);
    assert.equal(debitLedgerInserted, true);
  });

  it('rejectWithdrawal mengembalikan dana ke saldo available & mencatat ledger refund', async () => {
    let curAvailable = 50000n;
    let curWithdrawn = 50000n;
    let refundLedgerInserted = false;

    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string, values: readonly unknown[] = []) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('FROM agent_withdrawals') && text.includes('WHERE id = $1')) {
              return {
                rows: [{
                  id: 777n,
                  withdrawal_number: 'WD-202611-TEST',
                  wallet_id: 10n,
                  amount_idr: 50000n,
                  admin_fee_idr: 0n,
                  net_amount_idr: 50000n,
                  bank_name: 'BCA',
                  bank_account_number: '1234567890',
                  bank_account_name: 'Mitra Agen',
                  withdrawal_status: 'requested',
                  requested_at: '2026-11-11T00:00:00Z',
                  approved_at: null,
                  transfer_ref: null,
                  rejection_reason: null,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('FROM agent_wallets') && text.includes('WHERE id = $1 FOR UPDATE')) {
              return {
                rows: [{
                  id: 10n,
                  available_balance_idr: curAvailable,
                  held_balance_idr: 0n,
                  withdrawn_total_idr: curWithdrawn,
                }] as unknown as R[],
                rowCount: 1,
              };
            }
            if (text.includes('UPDATE agent_wallets') && text.includes('SET available_balance_idr = $2')) {
              curAvailable = BigInt(values[1] as bigint);
              curWithdrawn = BigInt(values[3] as bigint);
              return { rows: [], rowCount: 1 };
            }
            if (text.includes('INSERT INTO wallet_transactions')) {
              refundLedgerInserted = true;
              return { rows: [{ id: 992n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('UPDATE agent_withdrawals') && text.includes("SET withdrawal_status = 'rejected'")) {
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const service = new AgentWalletService(pool);
    await service.rejectWithdrawal(777n, 'Rekening tujuan salah');

    assert.equal(curAvailable, 100000n, 'saldo harus dikembalikan penuh');
    assert.equal(curWithdrawn, 0n);
    assert.equal(refundLedgerInserted, true);
  });

  it('auditWalletBalanceVsLedger membuktikan stored available == computed sum ledger', async () => {
    const pool: Connectable<ReleasableClient> = {
      async connect() {
        return {
          async query<R extends object>(text: string) {
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
            if (text.includes('SELECT available_balance_idr FROM agent_wallets')) {
              return { rows: [{ available_balance_idr: 75000n }] as unknown as R[], rowCount: 1 };
            }
            if (text.includes('SUM(CASE WHEN balance_effect =')) {
              return { rows: [{ computed: 75000n }] as unknown as R[], rowCount: 1 };
            }
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    };

    const service = new AgentWalletService(pool);
    const audit = await service.auditWalletBalanceVsLedger(10n);

    assert.equal(audit.storedAvailableIdr, '75000');
    assert.equal(audit.computedAvailableIdr, '75000');
    assert.equal(audit.isConsistent, true);
  });
});
