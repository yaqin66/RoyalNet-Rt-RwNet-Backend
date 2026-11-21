-- ============================================================================
--  ROLLBACK MIGRASI 0002 — revenue_targets
--  Menghapus tabel yang dibuat oleh 0002_revenue_targets.sql.
--  Index dan constraint ikut terhapus bersama tabel.
-- ============================================================================

DROP TABLE IF EXISTS revenue_targets;
