-- ============================================================================
--  db/smoke-test.sql  ::  Verifikasi perilaku skema RoyalNet
--  Jalankan SETELAH db/init.sql:
--    psql -v ON_ERROR_STOP=1 -d royalnet_ddltest -f db/smoke-test.sql
--  Semua langkah berada dalam satu transaksi yang di-ROLLBACK sehingga tidak
--  meninggalkan data uji. Pelanggaran invariant -> RAISE EXCEPTION -> psql stop.
-- ============================================================================
\set ON_ERROR_STOP on
SET client_min_messages = notice;

BEGIN;

-- 0. Inventory objek
SELECT object_kind, object_count FROM v_schema_inventory ORDER BY object_kind;

DO $t$
DECLARE v_tables integer;
BEGIN
    SELECT object_count INTO v_tables FROM v_schema_inventory WHERE object_kind = 'table';
    IF v_tables < 35 THEN
        RAISE EXCEPTION 'FAIL: hanya % tabel, minimal 35', v_tables;
    END IF;
    RAISE NOTICE 'OK-0 inventory: % tabel', v_tables;
END
$t$;

-- 1. Prorata daily_actual: 20 Jan s/d 31 Jan = 12 dari 31 hari
DO $t$
DECLARE r record;
BEGIN
    SELECT * INTO r FROM fn_proration_factor(DATE '2026-01-20', DATE '2026-01-31', 0::smallint);
    IF r.days_used <> 12 OR r.days_in_month <> 31 THEN
        RAISE EXCEPTION 'FAIL prorata: days_used=% days_in_month=%', r.days_used, r.days_in_month;
    END IF;
    IF r.factor <> ROUND(12::numeric / 31::numeric, 5) THEN
        RAISE EXCEPTION 'FAIL prorata factor=%', r.factor;
    END IF;
    RAISE NOTICE 'OK-1 prorata: %/% hari, factor=%', r.days_used, r.days_in_month, r.factor;

    SELECT * INTO r FROM fn_proration_factor(DATE '2026-01-30', DATE '2026-01-31', 5::smallint);
    IF r.factor <> 0 THEN
        RAISE EXCEPTION 'FAIL min_proration: factor=%', r.factor;
    END IF;
    RAISE NOTICE 'OK-1b min_proration_days menolkan faktor';
END
$t$;

-- 2. Seed minimal
INSERT INTO users (username, email, phone, password_hash, full_name, user_role, staff_role_code)
VALUES ('smoke_admin', 'smoke_admin@royalnet.test', '081200000001', 'x', 'Smoke Admin', 'staff', 'owner');

INSERT INTO service_plans (kode, nama, service_type, speed_down_kbps, speed_up_kbps,
                           mikrotik_profile_name, monthly_price_idr, commission_onetime_idr,
                           commission_recurring_idr)
VALUES ('SMOKE-20', 'Smoke 20 Mbps', 'pppoe', 20000, 20000, 'SMOKE-20', 250000, 50000, 5000);

INSERT INTO network_routers (kode, nama, router_role, host, api_username, api_password_ref)
VALUES ('smoke_bng', 'Smoke BNG', 'bng', '10.0.0.1', 'api-bot', 'MIKROTIK_SMOKE_PASSWORD');

INSERT INTO customers (customer_code, full_name, phone, pppoe_username,
                       service_type, network_router_id, plan_id, plan_monthly_price_idr,
                       subscription_start_date, subscription_end_date, customer_status)
SELECT 'SMOKE001', 'Pelanggan Smoke', '081299999999', 'smoke001',
       'pppoe', r.id, p.id, p.monthly_price_idr,
       DATE '2026-01-20', DATE '2026-01-31', 'active'
FROM network_routers r CROSS JOIN service_plans p
WHERE r.kode = 'smoke_bng' AND p.kode = 'SMOKE-20';

DO $t$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM customers WHERE customer_code = 'SMOKE001') THEN
        RAISE EXCEPTION 'FAIL: customer smoke tidak terbuat';
    END IF;
    RAISE NOTICE 'OK-2 seed customer + plan + router';
END
$t$;

-- 3. Invoice prorata + validasi unique_code
INSERT INTO invoices (invoice_number, customer_id, customer_code, customer_name_snapshot,
                      invoice_type, plan_id, billing_period_start, billing_period_end,
                      issue_date, due_date, plan_price_snapshot_idr, subtotal_idr,
                      ppn_rate_percent, ppn_idr, total_idr,
                      prorated_days, proration_factor, is_prorated,
                      payment_method, unique_code, unique_code_active, invoice_status)
SELECT 'INV-PRORATE-0001', c.id, c.customer_code, c.full_name,
       'prorate', c.plan_id, DATE '2026-01-20', DATE '2026-01-31',
       DATE '2026-01-20', DATE '2026-01-25', 250000, 96774,
       11.00, 10645, 107419,
       12, 0.38710, TRUE,
       'bank_transfer', 321, TRUE, 'issued'
FROM customers c WHERE c.customer_code = 'SMOKE001';

DO $t$
BEGIN
    BEGIN
        UPDATE invoices SET unique_code = 42 WHERE invoice_number = 'INV-PRORATE-0001';
        RAISE EXCEPTION 'FAIL: unique_code 42 seharusnya ditolak CHECK';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'OK-3 unique_code CHECK menolak nilai di luar 100..999';
    END;
END
$t$;

DO $t$
BEGIN
    INSERT INTO invoices (invoice_number, customer_code, customer_name_snapshot,
                          issue_date, due_date, total_idr, payment_method,
                          unique_code, unique_code_active, invoice_status)
    VALUES ('INV-PRORATE-0002', 'SMOKE999', 'Konflik Kode',
            DATE '2026-01-20', DATE '2026-01-25', 100000, 'bank_transfer', 321, TRUE, 'issued');
    RAISE EXCEPTION 'FAIL: unique_code aktif duplikat seharusnya ditolak';
EXCEPTION
    WHEN unique_violation THEN
        RAISE NOTICE 'OK-3b unique index menolak unique_code aktif duplikat';
END
$t$;

-- 4. Idempotency webhook mutasi bank
INSERT INTO payments (payment_reference, invoice_id, customer_id, provider, payment_method,
                      provider_transaction_id, amount_idr, sender_bank_ref,
                      payment_status, signature_valid, settled_at)
SELECT 'PAY-SMOKE-0001', i.id, i.customer_id, 'moota', 'bank_transfer',
       'MOOTA-TRX-1', 107419, 'MOOTA-REF-1', 'settled', TRUE, now()
FROM invoices i WHERE i.invoice_number = 'INV-PRORATE-0001';

DO $t$
BEGIN
    INSERT INTO payments (payment_reference, provider, payment_method,
                          provider_transaction_id, amount_idr, payment_status)
    VALUES ('PAY-DUP-0001', 'moota', 'bank_transfer', 'MOOTA-TRX-1', 107419, 'settled');
    RAISE EXCEPTION 'FAIL: webhook duplikat seharusnya ditolak';
EXCEPTION
    WHEN unique_violation THEN
        RAISE NOTICE 'OK-4 webhook duplikat ditolak unique index provider_transaction_id';
END
$t$;

-- 5. Invariant kapasitas ODP (used + reserved <= capacity)
INSERT INTO pops (kode, nama) VALUES ('SMOKE-POP', 'Smoke POP');
INSERT INTO odcs (pop_id, kode, nama, total_ports)
SELECT id, 'SMOKE-ODC', 'Smoke ODC', 8 FROM pops WHERE kode = 'SMOKE-POP';
INSERT INTO optical_points (kode, nama, odc_id, port_capacity, port_used, port_reserved,
                            latitude, longitude)
SELECT 'SMOKE-ODP', 'Smoke ODP', o.id, 8, 6, 2, -6.900000, 107.600000
FROM odcs o WHERE o.kode = 'SMOKE-ODC';

DO $t$
BEGIN
    BEGIN
        UPDATE optical_points SET port_reserved = 3 WHERE kode = 'SMOKE-ODP';
        RAISE EXCEPTION 'FAIL: overbooking port ODP seharusnya ditolak';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'OK-5 kapasitas ODP dijaga CHECK (6+3 > 8 ditolak)';
    END;

    IF EXISTS (SELECT 1 FROM fn_nearest_available_odp(-6.900000, 107.600000, 5000, 10)
               WHERE kode = 'SMOKE-ODP') THEN
        RAISE EXCEPTION 'FAIL: ODP penuh masih muncul di kandidat';
    END IF;
    RAISE NOTICE 'OK-5b ODP penuh (port_free=0) tidak muncul di fn_nearest_available_odp';
END
$t$;

-- 6. ODP tersedia terdeteksi + jarak wajar
DO $t$
DECLARE r record;
BEGIN
    UPDATE optical_points SET port_used = 1, port_reserved = 0 WHERE kode = 'SMOKE-ODP';
    SELECT * INTO r FROM fn_nearest_available_odp(-6.900500, 107.600500, 5000, 5)
    WHERE kode = 'SMOKE-ODP';
    IF r.optical_point_id IS NULL THEN
        RAISE EXCEPTION 'FAIL: ODP tersedia tidak terdeteksi';
    END IF;
    IF r.distance_m IS NULL OR r.distance_m > 200 THEN
        RAISE EXCEPTION 'FAIL: jarak tidak wajar (%)', r.distance_m;
    END IF;
    RAISE NOTICE 'OK-6 ODP tersedia terdeteksi, jarak=% m, port_free=%',
                 r.distance_m, r.port_free;
END
$t$;

-- 7. Invoice komisi wajib menunjuk parent_invoice_id
DO $t$
BEGIN
    BEGIN
        INSERT INTO invoices (invoice_number, customer_code, customer_name_snapshot,
                              invoice_type, issue_date, due_date, total_idr, invoice_status)
        VALUES ('INV-KOMISI-BAD', 'SMOKE001', 'x', 'commission',
                DATE '2026-01-20', DATE '2026-01-25', 5000, 'draft');
        RAISE EXCEPTION 'FAIL: invoice komisi tanpa parent seharusnya ditolak';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'OK-7 invoice_type=commission tanpa parent_invoice_id ditolak';
    END;
END
$t$;

-- 8. Ledger konsumabel: arah qty konsisten dengan movement_type
INSERT INTO warehouses (kode, nama) VALUES ('SMOKE-WH', 'Gudang Smoke');
INSERT INTO consumables (kode, nama, kategori, satuan, stok_minimum)
VALUES ('KABEL_DROP_100', 'Kabel Drop 100m', 'kabel', 'roll', 5);

DO $t$
BEGIN
    BEGIN
        INSERT INTO consumable_inventory (consumable_id, warehouse_id, movement_type,
                                          qty_change, stock_after_qty)
        SELECT c.id, w.id, 'out', 5, 5 FROM consumables c, warehouses w
        WHERE c.kode = 'KABEL_DROP_100' AND w.kode = 'SMOKE-WH';
        RAISE EXCEPTION 'FAIL: movement out dengan qty positif seharusnya ditolak';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'OK-8 ledger arah qty divalidasi (out wajib qty negatif)';
    END;
END
$t$;

-- 9. View operasional dapat dieksekusi
SELECT customer_code, invoice_number, days_overdue FROM v_isolate_candidates LIMIT 5;
SELECT count(*) AS unisolate_candidates FROM v_unisolate_candidates;
SELECT device_category, device_status, device_count FROM v_device_stock_summary LIMIT 5;
SELECT count(*) AS consumable_rows FROM v_consumable_stock;
SELECT count(*) AS pipeline_rows FROM v_registration_pipeline;

-- 10. Trigger updated_at aktif (now() konstan dalam satu transaksi, jadi
--     buktikan trigger MENGISI ulang updated_at dengan now() transaksi).
DO $t$
DECLARE v_after timestamptz; v_now timestamptz;
BEGIN
    UPDATE customers SET notes = 'touch test', updated_at = TIMESTAMPTZ '2000-01-01 00:00:00+00'
    WHERE customer_code = 'SMOKE001';

    SELECT updated_at INTO v_after FROM customers WHERE customer_code = 'SMOKE001';
    SELECT now()      INTO v_now   FROM customers WHERE customer_code = 'SMOKE001' LIMIT 1;

    IF v_after = TIMESTAMPTZ '2000-01-01 00:00:00+00' THEN
        RAISE EXCEPTION 'FAIL: trigger trg_touch_updated_at tidak berjalan (updated_at tetap)';
    END IF;
    IF v_after <> v_now THEN
        RAISE EXCEPTION 'FAIL: updated_at (%) != now() (%)', v_after, v_now;
    END IF;
    RAISE NOTICE 'OK-10 trigger trg_touch_updated_at menimpa updated_at dengan now()';
END
$t$;

-- 11. Outbox dedupe
INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload_json, dedupe_key)
VALUES ('invoice', 1, 'network.unisolate.requested', '{"customer_id":1}'::jsonb, 'unisolate:smoke:1');

DO $t$
BEGIN
    INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload_json, dedupe_key)
    VALUES ('invoice', 1, 'network.unisolate.requested', '{"customer_id":1}'::jsonb, 'unisolate:smoke:1');
    RAISE EXCEPTION 'FAIL: outbox dedupe_key duplikat seharusnya ditolak';
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'OK-11 outbox dedupe_key mencegah event ganda';
END
$t$;

ROLLBACK;

\echo '=== SEMUA SMOKE TEST LULUS (data di-ROLLBACK) ==='


