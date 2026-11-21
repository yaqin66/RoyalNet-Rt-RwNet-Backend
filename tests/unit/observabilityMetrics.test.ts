import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TxClient } from '../../src/core/database/transaction.js';
import { ObservabilityService } from '../../src/modules/observability/services/ObservabilityService.js';

/**
 * Fake TxClient: setiap panggilan query() dicocokkan ke handler berdasarkan
 * penanda (marker) di dalam teks SQL. Tidak ada koneksi DB/Redis sama sekali.
 */
interface FakeRow {
  [key: string]: unknown;
}

type QueryResult = { rows: FakeRow[]; rowCount: number | null };

function fakeDb(handlers: readonly { marker: string; rows: FakeRow[] }[]): TxClient {
  const query = (async (text: string): Promise<QueryResult> => {
    const sql = typeof text === 'string' ? text : '';
    for (const handler of handlers) {
      if (sql.includes(handler.marker)) {
        return { rows: handler.rows, rowCount: handler.rows.length };
      }
    }
    throw new Error(`Query tidak dikenali oleh fake DB: ${sql.slice(0, 80)}`);
  }) as unknown as TxClient['query'];

  return { query } as unknown as TxClient;
}

const FULL_ROWS: readonly { marker: string; rows: FakeRow[] }[] = [
  {
    marker: 'GROUP BY isolate_status',
    rows: [
      { status: 'normal', cnt: 120 },
      { status: 'walled_garden', cnt: 5 },
    ],
  },
  { marker: 'GROUP BY publish_state', rows: [{ state: 'pending', cnt: 3 }] },
  { marker: 'GROUP BY action_status', rows: [{ status: 'running', cnt: 2 }] },
  { marker: "invoice_status IN ('issued', 'pending', 'partial')", rows: [{ cnt: 9 }] },
  { marker: 'FROM trouble_tickets', rows: [{ cnt: 4 }] },
  { marker: 'FROM whatsapp_message_logs', rows: [{ status: 'sent', cnt: 11 }] },
  {
    marker: 'olts_degraded',
    rows: [
      {
        routers_cnt: 2,
        routers_degraded: 1,
        routers_unreachable: 0,
        olts_cnt: 3,
        olts_degraded: 1,
      },
    ],
  },
  {
    marker: 'ORDER BY router_role, kode',
    rows: [
      {
        id: '3',
        kode: 'router_ccr2004_core',
        nama: 'MikroTik CCR2004 Core 101.1',
        router_role: 'core',
        health_status: 'healthy',
        last_cpu_load_pct: 12,
        last_seen_at: new Date('2026-11-13T02:00:00.000Z'),
      },
    ],
  },
  { marker: 'FROM olts', rows: [] },
  { marker: 'previous_month_idr', rows: [{ current_month_idr: '1750000', previous_month_idr: '1400000' }] },
  {
    marker: "to_char(date_trunc('month'",
    rows: [
      { period: '2026-10', revenue_idr: '1400000', target_idr: '1500000' },
      { period: '2026-11', revenue_idr: '1750000', target_idr: null },
    ],
  },
  { marker: 'FROM revenue_targets', rows: [{ target_idr: '2000000' }] },
  {
    marker: "session_state = 'active'",
    rows: [{ active_cnt: 87, bytes_in_total: '3500000000', bytes_out_total: '900000000' }],
  },
  {
    marker: 'latest.network_router_id',
    rows: [
      {
        rx_bps: '125000000',
        tx_bps: '42000000',
        sampled_at: new Date('2026-11-13T02:05:00.000Z'),
      },
    ],
  },
  {
    marker: "date_trunc('hour', sampled_at)",
    rows: [
      { bucket: new Date('2026-11-13T01:00:00.000Z'), rx_bps: '100000000', tx_bps: '30000000' },
      { bucket: new Date('2026-11-13T02:00:00.000Z'), rx_bps: '125000000', tx_bps: '42000000' },
    ],
  },
];

describe('ObservabilityService.getMetrics (fake pg client)', () => {
  it('menghitung metrik financial & network dari hasil query, bukan hardcode', async () => {
    const service = new ObservabilityService(fakeDb(FULL_ROWS));
    const report = await service.getMetrics();

    // counts: dari GROUP BY, bukan angka statis
    assert.equal(report.counts.customersActive, 125);
    assert.equal(report.counts.customersIsolated, 5);
    assert.equal(report.counts.invoicesUnpaid, 9);
    assert.equal(report.counts.outboxPending, 3);
    assert.equal(report.counts.networkJobsRunning, 2);
    assert.equal(report.counts.ticketsOpen, 4);
    assert.equal(report.counts.whatsappSent, 11);
    assert.equal(report.counts.whatsappFailed, 0);

    // infrastructure: termasuk kolom baru yang sebelumnya memicu TS2739
    assert.equal(report.infrastructure.routersTotal, 2);
    assert.equal(report.infrastructure.routersDegraded, 1);
    assert.equal(report.infrastructure.routersUnreachable, 0);
    assert.equal(report.infrastructure.oltsTotal, 3);
    assert.equal(report.infrastructure.oltsDegraded, 1);

    // financial: BIGINT dari DB di-parse menjadi number rupiah utuh
    assert.equal(report.financial.monthlyRevenue, 1_750_000);
    assert.equal(report.financial.previousMonthRevenue, 1_400_000);
    assert.equal(report.financial.revenueGrowthPercent, 25);
    assert.equal(report.financial.targetRevenue, 2_000_000);
    assert.equal(report.financial.history.length, 2);
    assert.deepEqual(report.financial.history[1], { month: '2026-11', revenue: 1_750_000, target: 0 });

    // network: ringkasan dari DB (tanpa memanggil MikroTik)
    assert.equal(report.network.mikrotikTotal, 2);
    assert.equal(report.network.mikrotikActive, 1);
    assert.equal(report.network.pppoeActiveSessions, 87);
    assert.equal(report.network.bandwidthRxMbps, 3500);
    assert.equal(report.network.bandwidthTxMbps, 900);
    assert.equal(report.network.lastProbeAt, '2026-11-13T02:05:00.000Z');
    assert.equal(report.network.trafficHistory.length, 2);
    assert.deepEqual(report.network.trafficHistory[0], { time: '01:00', rx: 100, tx: 30 });

    // routers/olts per-perangkat
    assert.equal(report.network.routers.length, 1);
    assert.equal(report.network.routers[0]?.kode, 'router_ccr2004_core');
    assert.equal(report.network.routers[0]?.cpuLoadPct, 12);
    assert.equal(report.network.olts.length, 0);

    // health: degraded karena ada router degraded
    assert.equal(report.overallHealth, 'degraded');
  });

  it('tidak mengarang nilai saat DB masih kosong (baseline nol, bukan 342/685.4)', async () => {
    const emptyDb = fakeDb(
      FULL_ROWS.map((handler) => ({ marker: handler.marker, rows: [] as FakeRow[] })),
    );

    const service = new ObservabilityService(emptyDb);
    const report = await service.getMetrics();

    assert.equal(report.counts.customersActive, 0);
    assert.equal(report.counts.invoicesUnpaid, 0);
    assert.equal(report.financial.monthlyRevenue, 0);
    assert.equal(report.financial.revenueGrowthPercent, 0);
    assert.equal(report.financial.targetRevenue, null);
    assert.deepEqual(report.financial.history, []);
    assert.equal(report.network.mikrotikTotal, 0);
    assert.equal(report.network.pppoeActiveSessions, 0);
    assert.equal(report.network.bandwidthRxMbps, 0);
    assert.equal(report.network.bandwidthTxMbps, 0);
    assert.equal(report.network.lastProbeAt, null);
    assert.deepEqual(report.network.trafficHistory, []);
    assert.equal(report.overallHealth, 'healthy');
  });
});
