-- ============================================================================
--  db/verify-service-sql.sql
--  Memastikan setiap statement SQL di PaymentWebhookService.ts VALID terhadap
--  skema (di-parse & di-type-check oleh PostgreSQL) tanpa menjalankan mutasi.
--  Jalankan: psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/verify-service-sql.sql
-- ============================================================================
\set ON_ERROR_STOP on
SET client_min_messages = warning;
BEGIN;

PREPARE svc_lock_invoice (text, smallint) AS
SELECT i.id, i.customer_id, i.customer_code, i.customer_name_snapshot,
       i.invoice_number, i.invoice_type, i.payment_method,
       i.total_idr, i.paid_amount_idr, i.unique_code, i.unique_code_active,
       i.is_renewal, i.renewal_applied, i.due_date::text AS due_date,
       c.isolate_status, c.plan_id
  FROM invoices i
  JOIN customers c ON c.id = i.customer_id
 WHERE ($1::text IS NOT NULL AND i.invoice_number = $1)
    OR ($2::smallint IS NOT NULL AND i.unique_code = $2 AND i.unique_code_active)
 ORDER BY (i.invoice_number = $1) DESC NULLS LAST
 LIMIT 1
 FOR UPDATE OF i, c;

PREPARE svc_lock_invoice_by_id (bigint) AS
SELECT i.id, i.customer_id, i.customer_code, i.customer_name_snapshot,
       i.invoice_number, i.invoice_type, i.payment_method,
       i.total_idr, i.paid_amount_idr, i.unique_code, i.unique_code_active,
       i.is_renewal, i.renewal_applied, i.due_date::text AS due_date,
       c.isolate_status, c.plan_id
  FROM invoices i
  JOIN customers c ON c.id = i.customer_id
 WHERE i.id = $1
 FOR UPDATE OF i, c;

PREPARE svc_find_existing (text, text, text) AS
SELECT id, invoice_id
  FROM payments
 WHERE (provider = $1 AND provider_transaction_id = $2)
    OR ($3::text IS NOT NULL AND sender_bank_ref = $3)
 LIMIT 1;

PREPARE svc_insert_payment (
  varchar, bigint, bigint, bigint, varchar, varchar, varchar, varchar,
  bigint, bigint, smallint, varchar, varchar, varchar, jsonb, boolean, timestamptz
) AS
INSERT INTO payments (
  payment_reference, invoice_id, customer_id, channel_id,
  provider, payment_method, provider_transaction_id, external_ref,
  amount_idr, admin_fee_idr, unique_code,
  sender_bank, sender_name, sender_bank_ref,
  payment_status, raw_payload_json, signature_valid,
  received_at, settled_at, reconciled_at
) VALUES (
  $1, $2, $3, $4,
  $5, $6, $7, $8,
  $9, $10, $11,
  $12, $13, $14,
  'settled', $15::jsonb, $16,
  $17, $17, $17
)
RETURNING id;

PREPARE svc_apply_paid (bigint, varchar, bigint, timestamptz) AS
UPDATE invoices
   SET invoice_status     = $2,
       paid_amount_idr    = $3,
       paid_at            = CASE WHEN $2 IN ('paid', 'overpaid') THEN $4 ELSE paid_at END,
       unique_code_active = CASE WHEN $2 IN ('paid', 'overpaid') THEN FALSE ELSE unique_code_active END,
       renewal_applied    = CASE WHEN $2 IN ('paid', 'overpaid') AND is_renewal
                                 THEN TRUE ELSE renewal_applied END,
       record_version     = record_version + 1
 WHERE id = $1;

PREPARE svc_extend_subscription (bigint, int) AS
UPDATE customers
   SET subscription_end_date =
         (date_trunc('month',
                     GREATEST(COALESCE(subscription_end_date, CURRENT_DATE),
                              CURRENT_DATE)::timestamp)
          + (($2::int + 1) * INTERVAL '1 month'))::date - 1,
       record_version = record_version + 1
 WHERE id = $1
RETURNING subscription_end_date::text AS subscription_end_date;

PREPARE svc_clear_isolation (bigint) AS
UPDATE customers
   SET isolate_status       = 'normal',
       isolated_at          = NULL,
       promise_to_pay_date  = NULL,
       promise_to_pay_until = NULL,
       record_version       = record_version + 1
 WHERE id = $1
   AND isolate_status <> 'normal'
RETURNING id;

PREPARE svc_close_suspensions (bigint, timestamptz) AS
UPDATE isolation_suspensions
   SET ended_at   = $2,
       end_reason = CASE WHEN suspension_kind = 'promise_to_pay'
                         THEN 'promise_paid' ELSE 'paid' END
 WHERE customer_id = $1 AND ended_at IS NULL;

PREPARE svc_insert_commission (
  varchar, varchar, bigint, bigint, bigint, bigint, bigint,
  varchar, bigint, numeric, bigint, timestamptz
) AS
INSERT INTO commission_logs (
  commission_ref, beneficiary_type, agent_id, beneficiary_customer_id,
  invoice_id, customer_id, plan_id,
  commission_type, base_amount_idr, rate_percent, amount_idr,
  hold_until, commission_status
) VALUES (
  $1, $2, $3, $4,
  $5, $6, $7,
  $8, $9, $10::numeric, $11,
  $12, 'held'
)
ON CONFLICT (invoice_id, beneficiary_type,
             COALESCE(agent_id, beneficiary_customer_id), commission_type)
DO NOTHING
RETURNING id;

PREPARE svc_lock_wallet (bigint) AS
SELECT id, available_balance_idr, held_balance_idr
  FROM agent_wallets
 WHERE agent_id = $1
 FOR UPDATE;

PREPARE svc_credit_wallet (bigint, bigint, bigint, timestamptz) AS
UPDATE agent_wallets
   SET held_balance_idr    = $2,
       lifetime_earned_idr = lifetime_earned_idr + $3,
       last_activity_at    = $4,
       record_version      = record_version + 1
 WHERE id = $1;

PREPARE svc_wallet_ledger (
  bigint, bigint, bigint, bigint, bigint, bigint, varchar, varchar, timestamptz
) AS
INSERT INTO wallet_transactions (
  wallet_id, entry_type, balance_effect, amount_idr,
  balance_after_idr, held_after_idr, commission_log_id,
  invoice_id, reference_no, description, occurred_at
) VALUES (
  $1, 'commission_earned', 'none', $2,
  $3, $4, $5,
  $6, $7, $8, $9
)
RETURNING id;

PREPARE svc_link_commission_txn (bigint, bigint) AS
UPDATE commission_logs
   SET wallet_transaction_id = $2, updated_at = now()
 WHERE id = $1;

PREPARE svc_insert_commission_invoice (
  varchar, bigint, varchar, varchar, bigint, bigint, bigint, timestamptz, varchar, text
) AS
INSERT INTO invoices (
  invoice_number, customer_id, customer_code, customer_name_snapshot,
  invoice_type, plan_id, issue_date, due_date,
  plan_price_snapshot_idr, subtotal_idr, discount_idr, adjustment_idr,
  ppn_rate_percent, ppn_idr, total_idr, paid_amount_idr,
  payment_method, invoice_status, is_renewal, renewal_applied,
  paid_at, parent_invoice_id, commission_pass, notes
) VALUES (
  $1, $2, $3, $4,
  'commission', $5, ($8 AT TIME ZONE 'Asia/Jakarta')::date, ($8 AT TIME ZONE 'Asia/Jakarta')::date,
  0, $6, 0, 0,
  0, 0, $6, $6,
  'agent_wallet', 'paid', FALSE, FALSE,
  $8, $7, $9, $10
)
ON CONFLICT (parent_invoice_id) WHERE parent_invoice_id IS NOT NULL
DO NOTHING
RETURNING id;

PREPARE svc_reconcile_by_amount (bigint, bigint) AS
SELECT id, customer_id
  FROM invoices
 WHERE invoice_status IN ('issued', 'pending', 'partial')
   AND payment_method = 'bank_transfer'
   AND total_idr + COALESCE(unique_code, 0) BETWEEN $1::bigint - $2::bigint AND $1::bigint + $2::bigint
 ORDER BY abs(total_idr + COALESCE(unique_code, 0) - $1::bigint) ASC,
          due_date ASC
 LIMIT 1;

PREPARE svc_commission_recipient (bigint) AS
SELECT a.id AS agent_id, a.kode_agen,
       COALESCE(p.commission_onetime_idr,  a.komisi_onetime_idr)   AS commission_onetime_idr,
       COALESCE(p.commission_recurring_idr, a.komisi_recurring_idr) AS commission_recurring_idr,
       a.commission_hold_days
  FROM customers c
  LEFT JOIN agents a ON a.id = c.agent_id AND a.is_active AND a.deleted_at IS NULL
  LEFT JOIN service_plans p ON p.id = c.plan_id
 WHERE c.id = $1
   AND c.agent_id IS NOT NULL;

PREPARE svc_outbox_enqueue (varchar, bigint, varchar, varchar, varchar, jsonb) AS
INSERT INTO outbox_events (
  aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json
) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

\echo 'SEMUA STATEMENT SERVICE VALID TERHADAP SKEMA'

ROLLBACK;
