/**
 * runSqlSuite.ts
 * ---------------------------------------------------------------------------
 * Menjalankan file SQL kanonik (`db/*.sql`) memakai driver `pg` yang sama
 * dengan aplikasi, karena `psql` menolak kredensial `.env`.
 *
 * Pemakaian:
 *   npx tsx --env-file=.env src/scripts/runSqlSuite.ts db/init.sql db/smoke-test.sql
 */
import { readFileSync } from 'node:fs';

import { Client } from 'pg';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL belum di-set. Jalankan dengan --env-file=.env');
  }

  const files = process.argv.slice(2);
  if (files.length === 0) {
    throw new Error('Tidak ada file SQL yang diberikan.');
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const file of files) {
      const raw = readFileSync(file, 'utf8');
      // Meta-perintah psql (\set, \echo, \i, ...) tidak dikenal oleh server;
      // dibuang agar file kanonik tetap bisa dijalankan lewat driver `pg`.
      // BOM UTF-8 juga dibuang (beberapa file kanonik menyimpannya).
      const sql = raw
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .filter((line) => !/^\s*\\/.test(line))
        .join('\n');
      await client.query(sql);
      console.log(JSON.stringify({ msg: 'sql_file_ok', file }));
    }
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ msg: 'sql_file_failed', error: message }));
  process.exitCode = 1;
});
