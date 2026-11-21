/**
 * withTransaction — BEGIN/COMMIT/ROLLBACK + release yang dijamin.
 * ---------------------------------------------------------------------------
 * ATURAN (.clinerules §1):
 *  - Semua DML multi-tabel WAJIB lewat fungsi ini.
 *  - `client.release()` selalu dipanggil (finally).
 *  - Error asli diteruskan ulang setelah ROLLBACK; yang dilempar ke pemanggil
 *    adalah error domain (AppError) atau error asli — bukan error ROLLBACK.
 */
import type { Pool, PoolClient } from 'pg';

/** Subset PoolClient yang dipakai; memudahkan fake client di unit test. */
export interface TxClient {
  query<R extends object = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

/** Klien transaksi + release (subset PoolClient). */
export interface ReleasableClient extends TxClient {
  release(): void;
}

/**
 * Sumber koneksi. Generik agar test bisa memakai fake client yang hanya
 * mengimplementasikan query()+release(), sementara produksi memakai pg.Pool.
 */
export interface Connectable<TClient extends ReleasableClient = PoolClient> {
  connect(): Promise<TClient>;
}

/**
 * Jalankan `fn` di dalam satu transaksi.
 * @param pool Objek dengan `connect()` (pg.Pool atau fake).
 * @param fn   Callback yang menerima klien transaksi.
 */
export async function withTransaction<T, TClient extends ReleasableClient = PoolClient>(
  pool: Connectable<TClient>,
  fn: (client: TClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let settled = false;

  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    settled = true;
    return result;
  } catch (error) {
    if (!settled) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ROLLBACK gagal (mis. koneksi putus) — jangan menutupi error asli.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Overload praktis untuk pg.Pool. */
export function withPoolTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, fn);
}
