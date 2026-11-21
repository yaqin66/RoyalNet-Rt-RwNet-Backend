/**
 * ObservabilityService (Fase 10 — Observability & System Metrics)
 * ---------------------------------------------------------------------------
 * Menyediakan metrik live menyeluruh untuk monitoring operasional ISP:
 *  - Status Outbox & BullMQ
 *  - Status Network Action Jobs & Dead-Letter
 *  - Status Router BNG & OLT
 *  - Status Pesan WhatsApp
 *  - Evaluasi status kesehatan sistem (healthy / degraded / critical)
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface SystemMetricsReport {
  readonly timestamp: string;
  readonly overallHealth: 'healthy' | 'degraded' | 'critical';
  readonly counts: {
    readonly customersActive: number;
    readonly customersIsolated: number;
    readonly invoicesUnpaid: number;
    readonly outboxPending: number;
    readonly outboxFailedDeadLetter: number;
    readonly networkJobsRunning: number;
    readonly networkJobsDeadLetter: number;
    readonly ticketsOpen: number;
    readonly whatsappSent: number;
    readonly whatsappFailed: number;
  };
  readonly infrastructure: {
    readonly routersTotal: number;
    readonly routersDegraded: number;
    readonly routersUnreachable: number;
    readonly oltsTotal: number;
    readonly oltsDegraded: number;
  };
  readonly network: {
    readonly routers: readonly RouterHealthRow[];
    readonly olts: readonly OltHealthRow[];
    readonly mikrotikTotal: number;
    readonly mikrotikActive: number;
    readonly pppoeActiveSessions: number;
    readonly bandwidthRxMbps: number;
    readonly bandwidthTxMbps: number;
    readonly bandwidthCapacityMbps: number;
    readonly lastProbeAt: string | null;
    readonly trafficHistory: readonly TrafficHistoryPoint[];
  };
  readonly financial: {
    readonly monthlyRevenue: number;
    readonly previousMonthRevenue: number;
    readonly revenueGrowthPercent: number;
    readonly targetRevenue: number | null;
    readonly history: readonly RevenueHistoryPoint[];
  };
}

export interface TrafficHistoryPoint {
  readonly time: string;
  readonly rx: number;
  readonly tx: number;
}

export interface RevenueHistoryPoint {
  readonly month: string;
  readonly revenue: number;
  readonly target: number;
}

export interface RouterHealthRow {
  readonly id: number;
  readonly kode: string;
  readonly nama: string;
  readonly routerRole: string;
  readonly healthStatus: string;
  readonly cpuLoadPct: number | null;
  readonly lastSeenAt: string | null;
}

export interface OltHealthRow {
  readonly id: number;
  readonly kode: string;
  readonly nama: string;
  readonly vendor: string;
  readonly healthStatus: string;
  readonly lastPolledAt: string | null;
}

export class ObservabilityService {
  constructor(private readonly db: TxClient) {}

  async getMetrics(): Promise<SystemMetricsReport> {
    const [
      custRes,
      outboxRes,
      netRes,
      invRes,
      tktRes,
      waRes,
      infraRes,
      routerListRes,
      oltListRes,
      revenueRes,
      revenueHistoryRes,
      revenueTargetRes,
      sessionRes,
      trafficLatestRes,
      trafficHistoryRes,
    ] = await Promise.all([
      this.db.query<{ status: string; cnt: number }>(
        `SELECT isolate_status AS status, count(*)::int AS cnt
           FROM customers
          WHERE customer_status = 'active' AND deleted_at IS NULL
          GROUP BY isolate_status`,
      ),
      this.db.query<{ state: string; cnt: number }>(
        `SELECT publish_state AS state, count(*)::int AS cnt
           FROM outbox_events
          GROUP BY publish_state`,
      ),
      this.db.query<{ status: string; cnt: number }>(
        `SELECT action_status AS status, count(*)::int AS cnt
           FROM network_action_jobs
          GROUP BY action_status`,
      ),
      this.db.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
           FROM invoices
          WHERE invoice_status IN ('issued', 'pending', 'partial')`,
      ),
      this.db.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
           FROM trouble_tickets
          WHERE ticket_status IN ('open', 'assigned', 'in_progress') AND deleted_at IS NULL`,
      ),
      this.db.query<{ status: string; cnt: number }>(
        `SELECT message_status AS status, count(*)::int AS cnt
           FROM whatsapp_message_logs
          GROUP BY message_status`,
      ),
      this.db.query<{
        routers_cnt: number;
        routers_degraded: number;
        routers_unreachable: number;
        olts_cnt: number;
        olts_degraded: number;
      }>(
        `SELECT
           (SELECT count(*)::int FROM network_routers WHERE is_active = TRUE) AS routers_cnt,
           (SELECT count(*)::int FROM network_routers
             WHERE is_active = TRUE AND health_status = 'degraded') AS routers_degraded,
           (SELECT count(*)::int FROM network_routers
             WHERE is_active = TRUE AND health_status = 'unreachable') AS routers_unreachable,
           (SELECT count(*)::int FROM olts WHERE is_active = TRUE) AS olts_cnt,
           (SELECT count(*)::int FROM olts
             WHERE is_active = TRUE AND health_status = 'degraded') AS olts_degraded`,
      ),
      this.db.query<{
        id: string;
        kode: string;
        nama: string;
        router_role: string;
        health_status: string;
        last_cpu_load_pct: number | null;
        last_seen_at: Date | null;
      }>(
        `SELECT id, kode, nama, router_role, health_status, last_cpu_load_pct, last_seen_at
           FROM network_routers
          WHERE is_active = TRUE
          ORDER BY router_role, kode
          LIMIT 100`,
      ),
      this.db.query<{
        id: string;
        kode: string;
        nama: string;
        vendor: string;
        health_status: string;
        last_polled_at: Date | null;
      }>(
        `SELECT id, kode, nama, vendor, health_status, last_polled_at
           FROM olts
          WHERE is_active = TRUE
          ORDER BY kode
          LIMIT 100`,
      ),
      // Pendapatan bulan berjalan & bulan sebelumnya (dari invoices yang sudah lunas).
      this.db.query<{
        current_month_idr: string;
        previous_month_idr: string;
      }>(
        `SELECT
           COALESCE(SUM(paid_amount_idr) FILTER (
             WHERE date_trunc('month', COALESCE(paid_at, issue_date)::timestamp)
                 = date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')::timestamp)
           ), 0)::text AS current_month_idr,
           COALESCE(SUM(paid_amount_idr) FILTER (
             WHERE date_trunc('month', COALESCE(paid_at, issue_date)::timestamp)
                 = date_trunc('month', ((now() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '1 month')::timestamp)
           ), 0)::text AS previous_month_idr
         FROM invoices
        WHERE invoice_status IN ('paid', 'overpaid')
          AND paid_at IS NOT NULL`,
      ),
      // Riwayat pendapatan 6 bulan terakhir (agregat nyata per bulan).
      this.db.query<{ period: string; revenue_idr: string; target_idr: string | null }>(
        `SELECT to_char(date_trunc('month', i.paid_at AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM') AS period,
                COALESCE(SUM(i.paid_amount_idr), 0)::text AS revenue_idr,
                (SELECT rt.target_idr::text
                   FROM revenue_targets rt
                  WHERE rt.period_month = date_trunc('month', min(i.paid_at AT TIME ZONE 'Asia/Jakarta'))::date) AS target_idr
           FROM invoices i
          WHERE i.invoice_status IN ('paid', 'overpaid')
            AND i.paid_at IS NOT NULL
            AND i.paid_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '5 month')
          GROUP BY 1
          ORDER BY 1`,
      ),
      // Target pendapatan bulan berjalan (bila sudah ditetapkan admin).
      this.db.query<{ target_idr: string }>(
        `SELECT target_idr::text AS target_idr
           FROM revenue_targets
          WHERE period_month = date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta')::timestamp)::date
          LIMIT 1`,
      ),
      // Sesi PPPoE aktif + agregat byte (ringkasan dari DB, bukan memanggil MikroTik).
      this.db.query<{ active_cnt: number; bytes_in_total: string; bytes_out_total: string }>(
        `SELECT count(*)::int AS active_cnt,
                COALESCE(SUM(bytes_in), 0)::text AS bytes_in_total,
                COALESCE(SUM(bytes_out), 0)::text AS bytes_out_total
           FROM pppoe_sessions
          WHERE session_state = 'active'`,
      ),
      // Snapshot traffic terakhir per router (baris terbaru tiap router).
      this.db.query<{ rx_bps: string; tx_bps: string; sampled_at: Date }>(
        `SELECT ts.rx_bps::text AS rx_bps, ts.tx_bps::text AS tx_bps, ts.sampled_at
           FROM traffic_snapshots ts
           JOIN (
             SELECT network_router_id, max(sampled_at) AS last_at
               FROM traffic_snapshots
              GROUP BY network_router_id
           ) latest
             ON latest.network_router_id = ts.network_router_id
            AND latest.last_at = ts.sampled_at`,
      ),
      // Riwayat traffic 6 bucket jam terakhir.
      this.db.query<{ bucket: Date; rx_bps: string; tx_bps: string }>(
        `SELECT date_trunc('hour', sampled_at) AS bucket,
                COALESCE(SUM(rx_bps), 0)::text AS rx_bps,
                COALESCE(SUM(tx_bps), 0)::text AS tx_bps
           FROM traffic_snapshots
          WHERE sampled_at >= now() - INTERVAL '6 hour'
          GROUP BY 1
          ORDER BY 1`,
      ),
    ]);

    let customersActive = 0;
    let customersIsolated = 0;
    for (const r of custRes.rows) {
      const c = Number(r.cnt);
      customersActive += c;
      if (r.status !== 'normal') {
        customersIsolated += c;
      }
    }

    const outboxMap = new Map(outboxRes.rows.map((r) => [r.state, Number(r.cnt)]));
    const netMap = new Map(netRes.rows.map((r) => [r.status, Number(r.cnt)]));
    const waMap = new Map(waRes.rows.map((r) => [r.status, Number(r.cnt)]));

    const outboxPending = outboxMap.get('pending') ?? 0;
    const outboxFailedDeadLetter = outboxMap.get('failed') ?? 0;
    const networkJobsRunning = netMap.get('running') ?? 0;
    const networkJobsDeadLetter = netMap.get('dead_letter') ?? 0;
    const routersDegraded = Number(infraRes.rows[0]?.routers_degraded ?? 0);

    // --- Financial (dari tabel invoices, tidak ada nominal hardcode) ---------
    const monthlyRevenue = Number(revenueRes.rows[0]?.current_month_idr ?? 0);
    const previousMonthRevenue = Number(revenueRes.rows[0]?.previous_month_idr ?? 0);
    const revenueGrowthPercent =
      previousMonthRevenue > 0
        ? Math.round(((monthlyRevenue - previousMonthRevenue) / previousMonthRevenue) * 1000) / 10
        : 0;
    const targetRevenueRow = revenueTargetRes.rows[0];
    const targetRevenue = targetRevenueRow ? Number(targetRevenueRow.target_idr) : null;
    const revenueHistory: RevenueHistoryPoint[] = revenueHistoryRes.rows.map((r) => ({
      month: r.period,
      revenue: Number(r.revenue_idr),
      target: r.target_idr === null ? 0 : Number(r.target_idr),
    }));

    // --- Network (dari pppoe_sessions + traffic_snapshots) -------------------
    const pppoeActiveSessions = Number(sessionRes.rows[0]?.active_cnt ?? 0);
    const bandwidthRxMbps = +(Number(sessionRes.rows[0]?.bytes_in_total ?? 0) / 1_000_000).toFixed(1);
    const bandwidthTxMbps = +(Number(sessionRes.rows[0]?.bytes_out_total ?? 0) / 1_000_000).toFixed(1);
    const latestSample = trafficLatestRes.rows[0];
    const trafficHistory: TrafficHistoryPoint[] = trafficHistoryRes.rows.map((r) => ({
      time: r.bucket.toISOString().slice(11, 16),
      rx: +(Number(r.rx_bps) / 1_000_000).toFixed(1),
      tx: +(Number(r.tx_bps) / 1_000_000).toFixed(1),
    }));

    let overallHealth: 'healthy' | 'degraded' | 'critical' = 'healthy';
    if (outboxFailedDeadLetter > 0 || networkJobsDeadLetter > 0 || routersDegraded > 0) {
      overallHealth = 'degraded';
    }
    if (outboxFailedDeadLetter > 20 || networkJobsDeadLetter > 10) {
      overallHealth = 'critical';
    }

    return {
      timestamp: new Date().toISOString(),
      overallHealth,
      counts: {
        customersActive,
        customersIsolated,
        invoicesUnpaid: Number(invRes.rows[0]?.cnt ?? 0),
        outboxPending,
        outboxFailedDeadLetter,
        networkJobsRunning,
        networkJobsDeadLetter,
        ticketsOpen: Number(tktRes.rows[0]?.cnt ?? 0),
        whatsappSent: waMap.get('sent') ?? 0,
        whatsappFailed: waMap.get('failed') ?? 0,
      },
      infrastructure: {
        routersTotal: Number(infraRes.rows[0]?.routers_cnt ?? 0),
        routersDegraded,
        routersUnreachable: Number(infraRes.rows[0]?.routers_unreachable ?? 0),
        oltsTotal: Number(infraRes.rows[0]?.olts_cnt ?? 0),
        oltsDegraded: Number(infraRes.rows[0]?.olts_degraded ?? 0),
      },
      network: {
        routers: routerListRes.rows.map((r) => ({
          id: Number(r.id),
          kode: r.kode,
          nama: r.nama,
          routerRole: r.router_role,
          healthStatus: r.health_status,
          cpuLoadPct: r.last_cpu_load_pct === null ? null : Number(r.last_cpu_load_pct),
          lastSeenAt: r.last_seen_at === null ? null : r.last_seen_at.toISOString(),
        })),
        olts: oltListRes.rows.map((o) => ({
          id: Number(o.id),
          kode: o.kode,
          nama: o.nama,
          vendor: o.vendor,
          healthStatus: o.health_status,
          lastPolledAt: o.last_polled_at === null ? null : o.last_polled_at.toISOString(),
        })),
        mikrotikTotal: Number(infraRes.rows[0]?.routers_cnt ?? 0),
        mikrotikActive: Math.max(
          0,
          Number(infraRes.rows[0]?.routers_cnt ?? 0) -
            Number(infraRes.rows[0]?.routers_degraded ?? 0) -
            Number(infraRes.rows[0]?.routers_unreachable ?? 0),
        ),
        pppoeActiveSessions,
        bandwidthRxMbps,
        bandwidthTxMbps,
        // Kapasitas uplink belum ada kolomnya di skema; 0 berarti "belum diketahui"
        // sehingga frontend menampilkan tanda "-" (bukan angka karangan).
        bandwidthCapacityMbps: 0,
        lastProbeAt: latestSample ? latestSample.sampled_at.toISOString() : null,
        trafficHistory,
      },
      financial: {
        monthlyRevenue,
        previousMonthRevenue,
        revenueGrowthPercent,
        targetRevenue,
        history: revenueHistory,
      },
    };
  }
}
