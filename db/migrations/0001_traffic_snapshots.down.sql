-- ============================================================================
--  ROLLBACK MIGRASI 0001 — traffic_snapshots
--  Menghapus tabel yang dibuat oleh 0001_traffic_snapshots.sql.
--  Index dan constraint ikut terhapus bersama tabel.
-- ============================================================================

DROP TABLE IF EXISTS traffic_snapshots;
