/**
 * TrafficSnapshotWorker (Fase A/B — pengisi tabel traffic_snapshots)
 * ---------------------------------------------------------------------------
 * Setiap interval (default 60 detik):
 *   1. Ambil router aktif dari `network_routers`.
 *   2. Untuk tiap router: SATU sesi RouterOS API, baca `/interface/print` +
 *      `/interface/monitor-traffic =interface=<iface> =once`, lalu tutup sesi
 *      di `finally` (`.clinerules §3`: satu job = satu sesi, logout di finally).
 *   3. INSERT hasilnya ke `traffic_snapshots` secara parameterized & chunked.
 *   4. Bersihkan baris lebih tua dari `retentionHours`.
 *
 * Catatan kepatuhan:
 *  - Worker ini TIDAK dipanggil dari jalur HTTP; dashboard hanya membaca DB.
 *  - Serialisasi per router (bukan Promise.all ke satu router).
 *  - Rate limit & concurrency tetap dihormati oleh pemanggil transport.
 */
import type { Pool } from 'pg';

import type { Logger } from '../core/logger.js';
import type { MikroTikTransport } from '../integrations/mikrotik/FakeMikroTikTransport.js';

export interface TrafficSnapshotWorkerOptions {
  readonly pool: Pool;
  readonly transport: MikroTikTransport;
  readonly logger: Logger;
  /** Interval sampling dalam milidetik (default 60_000). */
  readonly intervalMs?: number;
  /** Umur retensi snapshot dalam jam (default 168 = 7 hari). */
  readonly retentionHours?: number;
}

interface ActiveRouterRow {
  id: string;
  kode: string;
}

export class TrafficSnapshotWorker {
  private readonly pool: Pool;
  private readonly transport: MikroTikTransport;
  private readonly logger: Logger;
  private readonly intervalMs: number;
  private readonly retentionHours: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(options: TrafficSnapshotWorkerOptions) {
    this.pool = options.pool;
    this.transport = options.transport;
    this.logger = options.logger;
    this.intervalMs = options.intervalMs ?? 60_000;
    this.retentionHours = options.retentionHours ?? 168;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) => {
        this.logger.error({
          msg: 'traffic_snapshot_run_error',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, this.intervalMs);
    this.logger.info({ msg: 'traffic_snapshot_worker_started', intervalMs: this.intervalMs });
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info({ msg: 'traffic_snapshot_worker_stopped' });
  }

  /** Satu putaran sampling. Publik agar bisa diuji tanpa timer. */
  async runOnce(): Promise<{ routers: number; rows: number }> {
    if (this.running) {
      return { routers: 0, rows: 0 };
    }
    this.running = true;
    try {
      const routers = await this.pool.query<ActiveRouterRow>(
        `SELECT id::text AS id, kode
           FROM network_routers
          WHERE is_active = TRUE
          ORDER BY kode`,
      );

      let totalRows = 0;
      // Serial per router: tidak ada Promise.all ke satu router.
      for (const router of routers.rows) {
        const inserted = await this.sampleRouter(router);
        totalRows += inserted;
      }

      await this.pool.query(
        `DELETE FROM traffic_snapshots
          WHERE sampled_at < now() - ($1::int * INTERVAL '1 hour')`,
        [this.retentionHours],
      );

      if (routers.rows.length > 0) {
        this.logger.info({
          msg: 'traffic_snapshot_cycle_complete',
          routers: routers.rows.length,
          rows: totalRows,
        });
      }
      return { routers: routers.rows.length, rows: totalRows };
    } finally {
      this.running = false;
    }
  }

  private async sampleRouter(router: ActiveRouterRow): Promise<number> {
    let session;
    try {
      session = await this.transport.openSession(router.kode);
    } catch (error: unknown) {
      this.logger.warn({
        msg: 'traffic_snapshot_session_failed',
        routerKode: router.kode,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }

    try {
      // Interface dinamis PPPoE bernama sama dengan username pelanggan.
      const sessions = await session.listPppActiveSessions();
      let inserted = 0;
      for (const active of sessions) {
        let stats;
        try {
          stats = await session.monitorInterfaceTraffic(active.username);
        } catch {
          // Interface bisa hilang di antara dua perintah; lewati saja.
          continue;
        }
        await this.pool.query(
          `INSERT INTO traffic_snapshots
             (network_router_id, interface_name, rx_bps, tx_bps)
           VALUES ($1::bigint, $2, $3::bigint, $4::bigint)`,
          [router.id, stats.interfaceName, stats.rxBps.toString(), stats.txBps.toString()],
        );
        inserted += 1;
      }
      return inserted;
    } catch (error: unknown) {
      this.logger.warn({
        msg: 'traffic_snapshot_sample_failed',
        routerKode: router.kode,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    } finally {
      // Wajib: satu sesi per job, logout di finally.
      await session.close().catch(() => undefined);
    }
  }
}
