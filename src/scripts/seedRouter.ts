/**
 * Seed Router Default: MikroTik CCR2004 (192.168.101.1)
 * ---------------------------------------------------------------------------
 * Mendaftarkan / memperbarui router fisik ke tabel `network_routers`
 * sesuai kontrak .clinerules §3 & §6:
 *  - Host: 192.168.101.1
 *  - Port API: 8728
 *  - Username: admin
 *  - Password Ref: 'MIKROTIK_CORE_PASSWORD' (nilai asli di .env)
 */
import { loadEnv } from '../config/env.js';
import { createPool } from '../core/database/pool.js';
import { createLogger } from '../core/logger.js';

async function seedRouter(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });
  const { pool, close } = createPool({ env, logger });

  try {
    const kode = 'router_ccr2004_core';
    const nama = 'MikroTik CCR2004 Core 101.1';
    const host = '192.168.101.1';
    const port = 8728;
    const username = 'admin';
    const passwordRef = 'MIKROTIK_CORE_PASSWORD';

    const result = await pool.query<{
      id: string;
      kode: string;
      nama: string;
      host: string;
      api_port: number;
    }>(
      `INSERT INTO network_routers (
         kode, nama, router_role, host, api_port, api_ssl_port, use_tls,
         api_username, api_password_ref, rate_limit_per_sec, max_concurrent_jobs,
         min_write_interval_ms, is_master, is_active, health_status
       ) VALUES (
         $1, $2, 'bng', $3, $4, 8729, FALSE,
         $5, $6, 10, 1, 200, TRUE, TRUE, 'unknown'
       )
       ON CONFLICT (kode) DO UPDATE
         SET nama = EXCLUDED.nama,
             host = EXCLUDED.host,
             api_port = EXCLUDED.api_port,
             use_tls = EXCLUDED.use_tls,
             api_username = EXCLUDED.api_username,
             api_password_ref = EXCLUDED.api_password_ref,
             is_active = TRUE,
             updated_at = now()
       RETURNING id::text AS id, kode, nama, host, api_port`,
      [kode, nama, host, port, username, passwordRef],
    );

    const row = result.rows[0];
    logger.info({
      msg: 'seed_router_success',
      routerId: row?.id,
      kode: row?.kode,
      nama: row?.nama,
      host: row?.host,
      api_port: row?.api_port,
      api_password_ref: passwordRef,
    });
  } catch (err) {
    logger.error({
      msg: 'seed_router_failed',
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  } finally {
    await close();
  }
}

void seedRouter();
