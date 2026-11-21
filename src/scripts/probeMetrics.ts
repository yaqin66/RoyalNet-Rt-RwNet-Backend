/**
 * probeMetrics.ts
 * ---------------------------------------------------------------------------
 * Menjalankan ObservabilityService.getMetrics() terhadap database nyata lalu
 * mencetak hasilnya. Dipakai untuk membuktikan dashboard membaca data dari DB
 * (bukan angka hardcode). Read-only.
 *
 * Pemakaian:
 *   npx tsx --env-file=.env src/scripts/probeMetrics.ts
 */
import { Pool } from 'pg';
import { ObservabilityService } from '../modules/observability/services/ObservabilityService.js';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL belum di-set. Jalankan dengan --env-file=.env');
  }

  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const service = new ObservabilityService(pool);
    const report = await service.getMetrics();
    console.log(
      JSON.stringify({
        msg: 'metrics_ok',
        overallHealth: report.overallHealth,
        counts: report.counts,
        infrastructure: report.infrastructure,
        financial: report.financial,
        network: {
          mikrotikTotal: report.network.mikrotikTotal,
          mikrotikActive: report.network.mikrotikActive,
          pppoeActiveSessions: report.network.pppoeActiveSessions,
          bandwidthRxMbps: report.network.bandwidthRxMbps,
          bandwidthTxMbps: report.network.bandwidthTxMbps,
          bandwidthCapacityMbps: report.network.bandwidthCapacityMbps,
          lastProbeAt: report.network.lastProbeAt,
          routersCount: report.network.routers.length,
          oltsCount: report.network.olts.length,
          trafficHistoryPoints: report.network.trafficHistory.length,
        },
      }),
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ msg: 'metrics_failed', error: message }));
  process.exitCode = 1;
});
