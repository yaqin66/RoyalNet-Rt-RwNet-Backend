/**
 * seedCustomerPortal.ts
 * ---------------------------------------------------------------------------
 * Menyiapkan akun user portal untuk pelanggan demo/uji coba.
 * Memasukkan user_role = 'customer', password_hash scrypt, dan menautkannya ke customers.user_id.
 */
import { loadEnv } from '../config/env.js';
import { createPool } from '../core/database/pool.js';
import { createLogger } from '../core/logger.js';
import { hashPassword } from '../modules/auth/services/passwordService.js';

async function seedCustomerPortal(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: 'info' });
  const { pool, close } = createPool({ env, logger });

  try {
    const custRes = await pool.query<{ id: string; customer_code: string; full_name: string; user_id: string | null }>(
      `SELECT id::text, customer_code, full_name, user_id::text
         FROM customers
        WHERE deleted_at IS NULL
        ORDER BY id DESC
        LIMIT 1`,
    );

    if (custRes.rows.length === 0) {
      console.log('Tidak ada pelanggan. Buat pelanggan terlebih dahulu.');
      return;
    }

    const customer = custRes.rows[0]!;
    const defaultPassword = 'user12345';
    const pwdHash = await hashPassword(defaultPassword);
    const username = customer.customer_code.toLowerCase();

    // Buat atau update akun user di tabel users
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (
         username, email, password_hash, full_name, user_role, is_active
       ) VALUES (
         $1, $2, $3, $4, 'customer', TRUE
       )
       ON CONFLICT ((lower(username))) DO UPDATE
         SET password_hash   = EXCLUDED.password_hash,
             is_active       = TRUE,
             failed_login_count = 0,
             locked_until    = NULL,
             updated_at      = now()
       RETURNING id::text`,
      [username, `${username}@royalnet.local`, pwdHash, customer.full_name],
    );

    const userId = userRes.rows[0]!.id;

    // Tautkan customers.user_id
    await pool.query(
      `UPDATE customers
          SET user_id = $1,
              updated_at = now()
        WHERE id = $2`,
      [userId, customer.id],
    );

    logger.info({
      msg: 'seed_customer_portal_success',
      customerId: customer.id,
      customerCode: customer.customer_code,
      fullName: customer.full_name,
      username,
      password: defaultPassword,
      note: `Gunakan Kode Pelanggan: ${customer.customer_code} dan Password: ${defaultPassword} di Portal Pelanggan.`,
    });
  } finally {
    await close();
  }
}

void seedCustomerPortal();
