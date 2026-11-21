-- ============================================================================
--  db/verify-functions.sql
--  Uji unit fungsi SQL kritis (date/uang). Gagal => psql berhenti (ON_ERROR_STOP).
--  Fokus: regresi bug "tambah 2 bulan" & pergeseran timezone pada date_trunc.
-- ============================================================================
\set ON_ERROR_STOP on
SET client_min_messages = notice;

BEGIN;

DO $t$
DECLARE
    r        record;
    v_case   record;
    v_result date;
    v_want   date;
BEGIN
    -- 1. fn_proration_factor: 20 Jan..31 Jan = 12/31
    SELECT * INTO r FROM fn_proration_factor(DATE '2026-01-20', DATE '2026-01-31',
                                             0::smallint);
    IF (r.days_used, r.days_in_month, r.factor) IS DISTINCT FROM
       (12::smallint, 31::smallint, ROUND(12::numeric / 31, 5)) THEN
        RAISE EXCEPTION 'FAIL prorata: %', r;
    END IF;
    RAISE NOTICE 'PASS prorata 12/31 = %', r.factor;

    -- 2. fn_proration_factor: bulan pendek & periode penuh
    SELECT * INTO r FROM fn_proration_factor(DATE '2026-02-01', DATE '2026-02-28',
                                             0::smallint);
    IF r.days_used <> 28 OR r.days_in_month <> 28 OR r.factor <> 1.00000 THEN
        RAISE EXCEPTION 'FAIL prorata februari: %', r;
    END IF;
    RAISE NOTICE 'PASS prorata februari penuh = %', r.factor;

    -- 3. Renewal +N bulan HARUS akhir bulan tujuan (bukan +2 bulan).
    --    Nama kolom sengaja `expected_date`, bukan `expected`, agar tidak
    --    bertabrakan dengan variabel PL/pgSQL (variable shadowing).
    FOR v_case IN
        SELECT * FROM (VALUES
            (DATE '2026-01-31', 1, DATE '2026-02-28'),
            (DATE '2026-01-15', 1, DATE '2026-02-28'),
            (DATE '2026-11-30', 1, DATE '2026-12-31'),
            (DATE '2026-01-31', 3, DATE '2026-04-30'),
            (DATE '2024-02-29', 12, DATE '2025-02-28')
        ) AS c(old_end, months, expected_date)
    LOOP
        v_result := fn_renewal_end_date(v_case.old_end, v_case.months, v_case.old_end);
        v_want := v_case.expected_date;
        IF v_result <> v_want THEN
            RAISE EXCEPTION 'FAIL renewal(% , +% bulan) = %, harus %',
                v_case.old_end, v_case.months, v_result, v_want;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS renewal: 5 kasus (termasuk 31 Jan -> 28 Feb, 29 Feb -> 28 Feb)';

    -- 4. Basis "sudah lewat" memakai hari ini (tidak memundurkan tanggal).
    v_result := fn_renewal_end_date(DATE '2020-05-10', 1, DATE '2026-11-07');
    v_want := (date_trunc('month', DATE '2026-11-07'::timestamp) + ((1 + 1) * INTERVAL '1 month'))::date - 1;
    IF v_result <> v_want THEN
        RAISE EXCEPTION 'FAIL renewal basis today: % <> %', v_result, v_want;
    END IF;
    RAISE NOTICE 'PASS renewal basis: end_date lampau dihitung dari hari ini = %', v_result;
END
$t$;

-- 5. Timezone sesi TIDAK boleh menggeser tanggal hasil renewal.
SET LOCAL TIME ZONE 'Pacific/Kiritimati';
DO $t$
DECLARE v_result date;
BEGIN
    v_result := fn_renewal_end_date(DATE '2026-12-20', 1, DATE '2026-12-20');
    IF v_result <> DATE '2027-01-31' THEN
        RAISE EXCEPTION 'FAIL tz Kiritimati: %', v_result;
    END IF;
    RAISE NOTICE 'PASS renewal bebas timezone (Kiritimati) = %', v_result;
END
$t$;

SET LOCAL TIME ZONE 'America/Sao_Paulo';
DO $t$
DECLARE v_result date;
BEGIN
    v_result := fn_renewal_end_date(DATE '2026-12-20', 1, DATE '2026-12-20');
    IF v_result <> DATE '2027-01-31' THEN
        RAISE EXCEPTION 'FAIL tz Sao_Paulo: %', v_result;
    END IF;
    RAISE NOTICE 'PASS renewal bebas timezone (Sao_Paulo) = %', v_result;
END
$t$;

ROLLBACK;

\echo '=== SEMUA FUNGSI & RUMUS TANGGAL LULUS ==='






