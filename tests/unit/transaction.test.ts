import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withTransaction, type TxClient } from '../../src/core/database/transaction.js';

/** Fake client transaksi; wajib punya release() agar cocok dengan PoolClient. */
interface FakeClient extends TxClient {
  release(): void;
}

interface FakePool {
  connect(): Promise<FakeClient>;
}

/**
 * Pool fake yang mencatat urutan query.
 * - failOn: query yang melempar error
 * - rollbackFails: mensimulasikan koneksi putus saat ROLLBACK
 */
function makeFakePool(options?: { failOn?: string; rollbackFails?: boolean }): {
  queries: string[];
  state: { released: boolean };
  pool: FakePool;
} {
  const queries: string[] = [];
  const state = { released: false };

  const pool: FakePool = {
    async connect(): Promise<FakeClient> {
      return {
        async query<R extends object = Record<string, unknown>>(
          text: string,
        ): Promise<{ rows: R[]; rowCount: number | null }> {
          queries.push(text);
          if (options?.rollbackFails === true && text === 'ROLLBACK') {
            throw new Error('rollback gagal: koneksi putus');
          }
          if (options?.failOn !== undefined && text === options.failOn) {
            throw new Error(`boom:${text}`);
          }
          return { rows: [], rowCount: 0 };
        },
        release(): void {
          state.released = true;
        },
      };
    },
  };

  return { queries, state, pool };
}

describe('withTransaction', () => {
  it('COMMIT saat sukses dan selalu release', async () => {
    const { queries, state, pool } = makeFakePool();

    const result = await withTransaction(pool, async (tx) => {
      await tx.query('SELECT 1');
      return 'ok';
    });

    assert.equal(result, 'ok');
    assert.deepEqual(queries, ['BEGIN', 'SELECT 1', 'COMMIT']);
    assert.equal(state.released, true);
  });

  it('ROLLBACK saat error lalu meneruskan error asli', async () => {
    const { queries, state, pool } = makeFakePool();

    await assert.rejects(
      withTransaction(pool, async (tx) => {
        await tx.query('SELECT 1');
        throw new Error('domain failure');
      }),
      (error: unknown) => error instanceof Error && error.message === 'domain failure',
    );

    assert.deepEqual(queries, ['BEGIN', 'SELECT 1', 'ROLLBACK']);
    assert.equal(state.released, true);
  });

  it('tidak COMMIT bila callback gagal', async () => {
    const { queries, pool } = makeFakePool();
    await assert.rejects(withTransaction(pool, async () => Promise.reject(new Error('x'))));
    assert.ok(!queries.includes('COMMIT'));
  });

  it('meneruskan error asli walau ROLLBACK gagal', async () => {
    const { pool } = makeFakePool({ rollbackFails: true });

    await assert.rejects(
      withTransaction(pool, async () => {
        throw new Error('error domain asli');
      }),
      (error: unknown) => error instanceof Error && error.message === 'error domain asli',
    );
  });

  it('release tetap dipanggil bila BEGIN gagal', async () => {
    const { state, pool } = makeFakePool({ failOn: 'BEGIN' });

    await assert.rejects(withTransaction(pool, async () => 'never'));
    assert.equal(state.released, true);
  });
});
