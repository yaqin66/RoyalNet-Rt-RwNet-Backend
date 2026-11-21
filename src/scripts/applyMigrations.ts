/**
 * applyMigrations.ts
 * ---------------------------------------------------------------------------
 * Menjalankan seluruh file migrasi idempotent di `db/migrations/*.sql`
 * (kecuali file `*.down.sql`) terhadap database yang ditunjuk DATABASE_URL.
 *
 * Aturan yang diikuti:
 *  - `.clinerules §2.2` : `db/init.sql` TIDAK diubah; perubahan skema lewat
 *    folder migrasi terpisah dan idempotent.
 *  - `.clinerules §2.5` : setelah migrasi, jalankan ulang suite verifikasi SQL.
 *  - Driver tunggal `pg`, tanpa ORM.
 *
 * Pemakaian:
 *   npm run db:migrate
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(scriptDir, '..', '..', 'db', 'migrations');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL belum di-set. Jalankan dengan --env-file=.env');
  }

  const entries = await readdir(migrationsDir);
  const upFiles = entries.filter((name) => name.endsWith('.sql') && !name.endsWith('.down.sql')).sort();

  if (upFiles.length === 0) {
    console.log(JSON.stringify({ msg: 'no_migrations_found', dir: migrationsDir }));
    return;
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const file of upFiles) {
      const fullPath = join(migrationsDir, file);
      const sql = await readFile(fullPath, 'utf8');
      await client.query(sql);
      console.log(JSON.stringify({ msg: 'migration_applied', file }));
    }
  } finally {
    await client.end();
  }

  console.log(JSON.stringify({ msg: 'migrations_done', count: upFiles.length }));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ msg: 'migration_failed', error: message }));
  process.exitCode = 1;
});
