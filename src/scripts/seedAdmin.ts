/**
 * Seed akun staff default (owner / superadmin) — HANYA untuk dev/uji.
 * ---------------------------------------------------------------------------
 * Pemakaian:  npm run seed:admin
 * - Username : SEED_ADMIN_USERNAME (default `admin`)
 * - Password : SEED_ADMIN_PASSWORD (default `admin123`, hanya di non-production)
 * - Role     : staff / `owner` (permissions ["*"] dari seed roles di init.sql)
 *
 * Idempoten: menjalankan ulang akan me-reset password, membuka kunci akun, dan
 * mengaktifkan kembali user tersebut. Konflik dideteksi lewat unique index
 * `ux_users_username_lower` (lower(username)).
 */
import { loadEnv } from '../config/env.js';
import { createPool } from '../core/database/pool.js';
import { createLogger } from '../core/logger.js';
import { hashPassword } from '../modules/auth/services/passwordService.js';

async function seedAdmin(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });

  const username = (process.env['SEED_ADMIN_USERNAME'] ?? 'admin').trim();
  const providedPassword = process.env['SEED_ADMIN_PASSWORD'];

  if (env.NODE_ENV === 'production' && (providedPassword === undefined || providedPassword === '')) {
    logger.error({
      msg: 'seed_admin_refused',
      reason: 'NODE_ENV=production wajib mengisi SEED_ADMIN_PASSWORD (password default dilarang)',
    });
    process.exitCode = 1;
    return;
  }

  const plainPassword = providedPassword !== undefined && providedPassword !== ''
    ? providedPassword
    : 'admin123';

  const { pool, close } = createPool({ env, logger });

  try {
    const roleCheck = await pool.query<{ kode: string }>(
      `SELECT kode FROM roles WHERE kode = $1`,
      ['owner'],
    );
    if (roleCheck.rowCount === 0) {
      logger.error({
        msg: 'seed_admin_failed',
        reason: "Role 'owner' tidak ditemukan. Jalankan db/init.sql terlebih dahulu.",
      });
      process.exitCode = 1;
      return;
    }

    const passwordHash = await hashPassword(plainPassword);

    const result = await pool.query<{ id: string; username: string }>(
      `INSERT INTO users (
         username, email, password_hash, full_name, user_role, staff_role_code, is_active
       ) VALUES (
         $1, 'admin@royalnet.id', $2, 'Administrator RoyalNet', 'staff', 'owner', TRUE
       )
       ON CONFLICT ((lower(username))) DO UPDATE
         SET password_hash           = EXCLUDED.password_hash,
             user_role               = 'staff',
             staff_role_code         = 'owner',
             is_active               = TRUE,
             deleted_at              = NULL,
             failed_login_count      = 0,
             locked_until            = NULL,
             last_password_change_at = now(),
             updated_at              = now()
       RETURNING id::text AS id, username`,
      [username, passwordHash],
    );

    const user = result.rows[0];
    logger.info({
      msg: 'seed_admin_success',
      user_id: user?.id,
      username: user?.username,
      role: 'owner',
    });
  } catch (err) {
    logger.error({
      msg: 'seed_admin_failed',
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  } finally {
    await close();
  }
}

void seedAdmin();
