-- ============================================================================
--  MIGRASI 0001 — traffic_snapshots
--  Tujuan : Menyimpan sampel traffic interface (bps) yang dikumpulkan WORKER
--           (bukan jalur HTTP) sehingga Dashboard dapat menampilkan ringkasan
--           bandwidth dari DATABASE tanpa membuka sesi RouterOS API saat halaman
--           dibuka. Skalabel: menambah router baru cukup menambah baris di
--           network_routers; agregat dashboard otomatis mengikuti.
--  Sifat  : Idempotent (IF NOT EXISTS). Tidak mengubah db/init.sql.
--  Rollback: db/migrations/0001_traffic_snapshots.down.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS traffic_snapshots (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    network_router_id   BIGINT         NOT NULL,
    interface_name      VARCHAR(64)    NOT NULL,
    sampled_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    rx_bps              BIGINT         NOT NULL DEFAULT 0,
    tx_bps              BIGINT         NOT NULL DEFAULT 0,

    CONSTRAINT traffic_snapshots_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE CASCADE,
    CONSTRAINT traffic_snapshots_interface_nonempty_chk
        CHECK (btrim(interface_name) <> ''),
    CONSTRAINT traffic_snapshots_bps_chk
        CHECK (rx_bps >= 0 AND tx_bps >= 0)
);

COMMENT ON TABLE traffic_snapshots IS
  'Sampel traffic interface dari worker polling RouterOS API. Bukan append-only ledger; boleh di-retensi.';
COMMENT ON COLUMN traffic_snapshots.rx_bps IS
  'Kecepatan terima (download dari sisi pelanggan) dalam bit per detik.';
COMMENT ON COLUMN traffic_snapshots.tx_bps IS
  'Kecepatan kirim (upload dari sisi pelanggan) dalam bit per detik.';

CREATE INDEX IF NOT EXISTS ix_traffic_snapshots_sampled_at
    ON traffic_snapshots (sampled_at DESC);
CREATE INDEX IF NOT EXISTS ix_traffic_snapshots_router_time
    ON traffic_snapshots (network_router_id, sampled_at DESC);
