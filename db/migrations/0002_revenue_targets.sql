-- ============================================================================
--  MIGRASI 0002 — revenue_targets
--  Tujuan : Menyimpan target pendapatan bulanan (garis target pada grafik
--           dashboard). Pendapatan realisasi TIDAK disimpan di sini; dihitung
--           dari tabel invoices (paid_amount_idr) agar tidak ada duplikasi
--           sumber kebenaran uang.
--  Sifat  : Idempotent (IF NOT EXISTS). Tidak mengubah db/init.sql.
--  Rollback: db/migrations/0002_revenue_targets.down.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS revenue_targets (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    period_month    DATE           NOT NULL,
    target_idr      BIGINT         NOT NULL,
    created_at      TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT revenue_targets_month_first_day_chk
        CHECK (period_month = (date_trunc('month', period_month::timestamp))::date),
    CONSTRAINT revenue_targets_amount_chk
        CHECK (target_idr >= 0)
);

COMMENT ON TABLE revenue_targets IS
  'Target pendapatan bulanan (BIGINT rupiah). Satu baris per bulan; realisasi dihitung dari invoices.';
COMMENT ON COLUMN revenue_targets.period_month IS
  'Selalu tanggal 1 bulan bersangkutan (dijaga oleh constraint revenue_targets_month_first_day_chk).';

CREATE UNIQUE INDEX IF NOT EXISTS ux_revenue_targets_month
    ON revenue_targets (period_month);
