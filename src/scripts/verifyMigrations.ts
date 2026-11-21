/**
 * verifyMigrations.ts
 * ---------------------------------------------------------------------------
 * Memverifikasi bahwa tabel & index hasil migrasi benar-benar ada di database,
 * lalu melaporkan kolom dan constraint-nya. Read-only (tidak mengubah data).
 *
 * Pemakaian:
 *   npx tsx --env-file=.env src/scripts/verifyMigrations.ts
 */
import { Client } from 'pg';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL belum di-set. Jalankan dengan --env-file=.env');
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const tables = await client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('traffic_snapshots', 'revenue_targets')
        ORDER BY table_name`,
    );
    console.log(JSON.stringify({ msg: 'tables', rows: tables.rows }));

    const columns = await client.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
      `SELECT table_name, column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('traffic_snapshots', 'revenue_targets')
        ORDER BY table_name, ordinal_position`,
    );
    for (const row of columns.rows) {
      console.log(JSON.stringify({ msg: 'column', ...row }));
    }

    const indexes = await client.query<{ tablename: string; indexname: string }>(
      `SELECT tablename, indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('traffic_snapshots', 'revenue_targets')
        ORDER BY tablename, indexname`,
    );
    console.log(JSON.stringify({ msg: 'indexes', rows: indexes.rows }));
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ msg: 'verify_failed', error: message }));
  process.exitCode = 1;
});
