-- ============================================================================
--  db/smoke-payment-flow.sql
--  Uji PERILAKU alur pembayaran (logika SQL yang dipakai PaymentWebhookService):
--    prorata -> unique code -> rekonsiliasi nominal -> settle -> perpanjangan
--    -> buka isolir -> komisi recurring (held) -> outbox un-isolate.
--  Semua di dalam transaksi yang di-ROLLBACK.
-- ============================================================================
\set ON_ERROR_STOP on
SET client_min_messages = notice;
BEGIN;

-- ---------------------------------------------------------------- seed ------
INSERT INTO service_plans (kode, nama, service_type, speed_down_kbps, speed_up_kbps,
                           mikrotik_profile_name, monthly_price_idr,
                           commission_onetime_idr, commission_recurring_idr)
VALUES ('FLOW-30', 'Flow 30 Mbps', 'pppoe', 30000, 30000, 'FLOW-30', 300000, 100000, 15000);

INSERT INTO network_routers (kode, nama, router_role, host, api_username, api_password_ref)
VALUES ('flow_bng', 'Flow BNG', 'bng', '10.0.0.2', 'api-bot', 'MIKROTIK_FLOW_PASSWORD');

INSERT INTO users (username, email, phone, password_hash, full_name, user_role)
VALUES ('flow_agent_user', 'flow_agent@royalnet.test', '081200001111', 'x', 'Agen Flow', 'agent');

INSERT INTO agents (user_id, kode_agen, nama_usaha, nama_pemilik,
                    komisi_onetime_idr, komisi_recurring_idr, commission_hold_days)
SELECT id, 'FLOWAGT', 'Mitra Flow', 'Agen Flow', 100000, 15000, 7
FROM users WHERE username = 'flow_agent_user';

INSERT INTO agent_wallets (agent_id)
SELECT id FROM agents WHERE kode_agen = 'FLOWAGT';

INSERT INTO customers (customer_code, full_name, phone, pppoe_username, service_type,
                       network_router_id, agent_id, plan_id, plan_monthly_price_idr,
                       subscription_start_date, subscription_end_date,
                       customer_status, isolate_status)
SELECT 'FLOW001', 'Pelanggan Flow', '081298888888', 'flow001', 'pppoe',
       r.id, a.id, p.id, p.monthly_price_idr,
       DATE '2026-01-20', DATE '2026-01-31', 'active', 'pppoe_profile'
FROM network_routers r
CROSS JOIN agents a
CROSS JOIN service_plans p
WHERE r.kode = 'flow_bng' AND a.kode_agen = 'FLOWAGT' AND p.kode = 'FLOW-30';

INSERT INTO isolation_suspensions (customer_id, suspension_kind, method,
                                   previous_profile, applied_profile)
SELECT id, 'isolation', 'pppoe_profile', 'FLOW-30', 'ISOLIR'
FROM customers WHERE customer_code = 'FLOW001';

-- ------------------------------------------- 1. prorata Januari (12 hari) ---
DO $t$
DECLARE r record; v_subtotal bigint; v_total bigint;
BEGIN
    SELECT * INTO r FROM fn_proration_factor(DATE '2026-01-20', DATE '2026-01-31', 0::smallint);
    v_subtotal := round(300000 * r.factor);
    v_total := v_subtotal + round(v_subtotal * 0.11);

    IF r.factor <> 0.38710 THEN
        RAISE EXCEPTION 'FAIL prorata factor=%', r.factor;
    END IF;

    INSERT INTO invoices (invoice_number, customer_id, customer_code, customer_name_snapshot,
                          invoice_type, plan_id, billing_period_start, billing_period_end,
                          issue_date, due_date, plan_price_snapshot_idr, subtotal_idr,
                          ppn_rate_percent, ppn_idr, total_idr, prorated_days, proration_factor,
                          is_prorated, is_renewal, payment_method, unique_code, unique_code_active,
                          invoice_status)
    SELECT 'INV-FLOW-0001', c.id, c.customer_code, c.full_name,
           'prorate', c.plan_id, DATE '2026-01-20', DATE '2026-01-31',
           DATE '2026-01-20', DATE '2026-01-25', 300000, v_subtotal,
           11.00, v_total - v_subtotal, v_total, r.days_used, r.factor,
           TRUE, TRUE, 'bank_transfer', 457, TRUE, 'issued'
    FROM customers c WHERE c.customer_code = 'FLOW001';

    RAISE NOTICE 'OK-F1 prorata: subtotal=% total=% (+kode unik 457)', v_subtotal, v_total;
END
$t$;

-- --------------------------------- 2. rekonsiliasi nominal mutasi bank ------
DO $t$
DECLARE v_id bigint; v_target bigint;
BEGIN
    SELECT total_idr + unique_code INTO v_target
    FROM invoices WHERE invoice_number = 'INV-FLOW-0001';

    SELECT id INTO v_id
      FROM invoices
     WHERE invoice_status IN ('issued', 'pending', 'partial')
       AND payment_method = 'bank_transfer'
       AND total_idr + COALESCE(unique_code, 0) BETWEEN v_target - 2 AND v_target + 2
     ORDER BY abs(total_idr + COALESCE(unique_code, 0) - v_target) ASC, due_date ASC
     LIMIT 1;

    IF v_id IS NULL THEN
        RAISE EXCEPTION 'FAIL rekonsiliasi: invoice tidak ditemukan untuk target %', v_target;
    END IF;
    RAISE NOTICE 'OK-F2 rekonsiliasi nominal menemukan invoice (target=% )', v_target;

    -- nominal meleset 1000 harus TIDAK cocok
    IF EXISTS (
        SELECT 1 FROM invoices
         WHERE invoice_number = 'INV-FLOW-0001'
           AND total_idr + COALESCE(unique_code, 0) BETWEEN (v_target + 1000) - 2
                                                        AND (v_target + 1000) + 2
    ) THEN
        RAISE EXCEPTION 'FAIL rekonsiliasi: nominal meleset ikut cocok';
    END IF;
    RAISE NOTICE 'OK-F2b nominal di luar toleransi tidak cocok';
END
$t$;

-- --------------------------- 3. settle: payment + invoice + renewal ----------
DO $t$
DECLARE
    v_inv       invoices;
    v_target    bigint;
    v_customer  bigint;
    v_end_before date;
    v_end_after  date;
BEGIN
    SELECT * INTO v_inv FROM invoices WHERE invoice_number = 'INV-FLOW-0001';
    v_target := v_inv.total_idr + COALESCE(v_inv.unique_code, 0);
    v_customer := v_inv.customer_id;

    SELECT subscription_end_date INTO v_end_before FROM customers WHERE id = v_customer;

    INSERT INTO payments (payment_reference, invoice_id, customer_id, provider, payment_method,
                          provider_transaction_id, amount_idr, unique_code, sender_bank,
                          sender_bank_ref, payment_status, signature_valid,
                          received_at, settled_at, reconciled_at)
    VALUES ('PAY-MOOTA-FLOW1', v_inv.id, v_customer, 'moota', 'bank_transfer',
            'MOOTA-FLOW-TRX-1', v_target, v_inv.unique_code, 'BCA',
            'MOOTA-FLOW-REF-1', 'settled', TRUE, now(), now(), now());

    UPDATE invoices
       SET invoice_status     = 'paid',
           paid_amount_idr    = v_target - COALESCE(unique_code, 0),
           paid_at            = now(),
           unique_code_active = FALSE,
           renewal_applied    = TRUE,
           record_version     = record_version + 1
     WHERE id = v_inv.id;

    UPDATE customers
       SET subscription_end_date =
             (date_trunc('month',
                         GREATEST(COALESCE(subscription_end_date, CURRENT_DATE),
                                  CURRENT_DATE)::timestamp)
              + ((1 + 1) * INTERVAL '1 month'))::date - 1,
           isolate_status = 'normal',
           isolated_at = NULL,
           promise_to_pay_date = NULL,
           promise_to_pay_until = NULL
     WHERE id = v_customer;

    UPDATE isolation_suspensions
       SET ended_at = now(), end_reason = 'paid'
     WHERE customer_id = v_customer AND ended_at IS NULL;

    SELECT subscription_end_date INTO v_end_after FROM customers WHERE id = v_customer;

    IF v_end_after <= v_end_before THEN
        RAISE EXCEPTION 'FAIL renewal: % -> %', v_end_before, v_end_after;
    END IF;
    -- Regresi bug: penambahan 1 bulan yang benar = AKHIR bulan berikutnya.
    -- (Bug historis: make_interval(months=>1) + INTERVAL '1 month - 1 day'
    --  menambah DUA bulan; dan date_trunc(date) bergeser oleh timezone sesi.)
    IF v_end_after <> (date_trunc('month',
                                   GREATEST(v_end_before, CURRENT_DATE)::timestamp)
                       + ((1 + 1) * INTERVAL '1 month'))::date - 1
    THEN
        RAISE EXCEPTION 'FAIL renewal off-by-one-month: % -> % (harus akhir bulan berikutnya)',
            v_end_before, v_end_after;
    END IF;
    RAISE NOTICE 'OK-F3 renewal: subscription_end_date % -> % (+1 bulan, akhir bulan)',
                 v_end_before, v_end_after;

    IF (SELECT isolate_status FROM customers WHERE id = v_customer) <> 'normal' THEN
        RAISE EXCEPTION 'FAIL un-isolir: status tidak kembali normal';
    END IF;
    IF EXISTS (SELECT 1 FROM isolation_suspensions
                WHERE customer_id = v_customer AND ended_at IS NULL) THEN
        RAISE EXCEPTION 'FAIL un-isolir: suspension masih terbuka';
    END IF;
    RAISE NOTICE 'OK-F3b isolir dibuka (isolate_status=normal, suspension ditutup)';
END
$t$;

-- ------------------------- 4. komisi recurring + wallet ledger ---------------
DO $t$
DECLARE
    v_inv       invoices;
    v_agent     bigint;
    v_commission bigint;
    v_wallet    agent_wallets;
    v_held_after bigint;
    v_txn       bigint;
BEGIN
    SELECT * INTO v_inv FROM invoices WHERE invoice_number = 'INV-FLOW-0001';
    SELECT a.id INTO v_agent FROM customers c JOIN agents a ON a.id = c.agent_id
     WHERE c.customer_code = 'FLOW001';

    -- insert komisi (idempotent via ON CONFLICT)
    INSERT INTO commission_logs (commission_ref, beneficiary_type, agent_id,
                                 invoice_id, customer_id, plan_id, commission_type,
                                 base_amount_idr, amount_idr, hold_until, commission_status)
    VALUES ('COM-INV-FLOW-0001-recurring', 'agent', v_agent,
            v_inv.id, v_inv.customer_id, v_inv.plan_id, 'recurring',
            v_inv.total_idr, 15000, now() + INTERVAL '7 days', 'held')
    ON CONFLICT (invoice_id, beneficiary_type,
                 COALESCE(agent_id, beneficiary_customer_id), commission_type)
    DO NOTHING
    RETURNING id INTO v_commission;

    IF v_commission IS NULL THEN
        RAISE EXCEPTION 'FAIL komisi: insert pertama tidak menghasilkan id';
    END IF;

    -- duplikat harus diabaikan
    INSERT INTO commission_logs (commission_ref, beneficiary_type, agent_id,
                                 invoice_id, customer_id, plan_id, commission_type,
                                 base_amount_idr, amount_idr, hold_until, commission_status)
    VALUES ('COM-INV-FLOW-0001-recurring-dup', 'agent', v_agent,
            v_inv.id, v_inv.customer_id, v_inv.plan_id, 'recurring',
            v_inv.total_idr, 15000, now() + INTERVAL '7 days', 'held')
    ON CONFLICT (invoice_id, beneficiary_type,
                 COALESCE(agent_id, beneficiary_customer_id), commission_type)
    DO NOTHING
    RETURNING id INTO v_commission;

    IF v_commission IS NOT NULL THEN
        RAISE EXCEPTION 'FAIL komisi: duplikat tidak dicegah';
    END IF;
    RAISE NOTICE 'OK-F4 komisi idempotent (duplikat tidak masuk)';

    -- wallet: kunci, kredit held, tulis ledger
    SELECT * INTO v_wallet FROM agent_wallets WHERE agent_id = v_agent FOR UPDATE;
    v_held_after := v_wallet.held_balance_idr + 15000;

    UPDATE agent_wallets
       SET held_balance_idr    = v_held_after,
           lifetime_earned_idr = lifetime_earned_idr + 15000,
           last_activity_at    = now()
     WHERE id = v_wallet.id;

    INSERT INTO wallet_transactions (wallet_id, entry_type, balance_effect, amount_idr,
                                     balance_after_idr, held_after_idr, commission_log_id,
                                     invoice_id, reference_no, description)
    VALUES (v_wallet.id, 'commission_earned', 'none', 15000,
            v_wallet.available_balance_idr, v_held_after,
            (SELECT id FROM commission_logs WHERE commission_ref = 'COM-INV-FLOW-0001-recurring'),
            v_inv.id, 'WTX-COM-INV-FLOW-0001-recurring', 'Komisi recurring')
    RETURNING id INTO v_txn;

    UPDATE commission_logs SET wallet_transaction_id = v_txn
     WHERE commission_ref = 'COM-INV-FLOW-0001-recurring';

    IF (SELECT held_balance_idr FROM agent_wallets WHERE id = v_wallet.id) <> 15000 THEN
        RAISE EXCEPTION 'FAIL wallet: held_balance tidak 15000';
    END IF;
    IF (SELECT available_balance_idr FROM agent_wallets WHERE id = v_wallet.id) <> 0 THEN
        RAISE EXCEPTION 'FAIL wallet: available_balance harus 0 (masa hold)';
    END IF;
    RAISE NOTICE 'OK-F4b komisi masuk held_balance (15000), available tetap 0';
END
$t$;

-- ----------------------------------- 5. outbox un-isolate --------------------
DO $t$
BEGIN
    INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name,
                               dedupe_key, payload_json)
    SELECT 'customer', c.id, 'network.unisolate.requested', 'network',
           'unisolate:' || c.id || ':INV-FLOW-0001',
           jsonb_build_object('customerId', c.id, 'trigger', 'payment_webhook')
    FROM customers c WHERE c.customer_code = 'FLOW001';

    IF NOT EXISTS (
        SELECT 1 FROM outbox_events
         WHERE event_type = 'network.unisolate.requested'
           AND publish_state = 'pending'
    ) THEN
        RAISE EXCEPTION 'FAIL outbox: event un-isolate tidak tertulis';
    END IF;
    RAISE NOTICE 'OK-F5 outbox un-isolate tertulis (pending) untuk publisher worker';
END
$t$;

ROLLBACK;

\echo '=== FLOW PEMBAYARAN LULUS & DATA DI-ROLLBACK ==='

