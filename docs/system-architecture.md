# RoyalNet — System Architecture (BUKU SUCI)

> **Status:** CANONICAL. Jika kode bertentangan dengan dokumen ini, kode yang salah.
> Validasi terakhir pada PostgreSQL 16.15 —
> **47 tabel, 195 index, 409 constraint, 31 trigger, 6 view, 71 function**,
> `init.sql` idempotent tanpa ERROR/WARNING, dan 4 suite uji lulus:
> `smoke-test.sql` (14), `verify-functions.sql`, `smoke-payment-flow.sql`,
> `verify-service-sql.sql` (16 statement).

## 1. Ringkasan Sistem

RoyalNet adalah backend BSS/OSS untuk ISP FTTH dan RT/RW Net. Satu domain
melayani tiga model bisnis sekaligus:

| Model | Ciri | Konsekuensi arsitektur |
|---|---|---|
| Retail FTTH (direct) | Pelanggan bayar ke perusahaan | AR invoice + VA/Mutasi |
| RT/RW Net (via mitra) | Agen mengelola populasi pelanggan | Bagi hasil (rw_net_share) + wallet agen |
| Reseller / Referral | Agen menjual plan, komisi per instalasi & per bulan | `commission_logs` + `agent_wallets` |

**Topologi fisik yang dimodelkan:** Internet/Transit → **CCR2004 (core, BNG)** →
**CRS326 (switch/aggregation)** → **OLT GPON (C-Data/VSOL)** → **ODC** →
**ODP (optical_points, kapasitas port)** → **ONT di rumah pelanggan**.

Skala saat ini: 100–400 pelanggan, target scale-up. Angka ini menentukan pilihan
desain: **satu writer queue per-router**, batch SQL, bukan microservice.

## 2. Peta Modul (8 modul)

| # | Modul | Tabel utama | Worker/Queue |
|---|---|---|---|
| 1 | Identity & Access | `users`, `roles`, `role_permissions`, `refresh_tokens`, `audit_logs` | — |
| 2 | Billing & Payment | `service_plans`, `invoices`, `invoice_items`, `payments`, `payment_channels` | `billing`, `payment-webhook` (HTTP in) |
| 3 | Agent & Commission | `agents`, `agent_wallets`, `wallet_transactions`, `commission_logs`, `agent_withdrawals` | `commission` |
| 4 | Network Automation | `network_routers`, `network_action_jobs`, `pppoe_sessions`, `isolation_suspensions`, `speed_boosts`, `data_usage_daily` | `network` |
| 5 | OLT & Optical | `olts`, `olt_ports`, `optical_points`, `optical_power_readings`, `ont_provisioning_requests` | `olt-poll`, `olt-provision` |
| 6 | GIS & Registration | `pops`, `odcs`, `optical_points`, `registrations_leads`, `technician_zones` | `dispatch` |
| 7 | Ticketing & Inventory | `trouble_tickets`, `work_orders`, `ticket_comments`, `ticket_categories`, `device_inventory`, `device_movements`, `consumables`, `consumable_inventory`, `warehouses` | `notification`, `dispatch` |
| 8 | Notification | `whatsapp_devices`, `notification_templates`, `whatsapp_message_logs` | `whatsapp` |

**Tabel lintas modul (infrastruktur):** `outbox_events` (transational outbox),
`inventory_action_types` (lookup ledger), `online_customers` *tidak ada* —
status online diambil dari `pppoe_sessions`.

## 3. Lapisan Aplikasi

```
HTTP (Fastify/Express)
  routes/            validasi skema input (JSON schema / zod), auth guard
  controllers/       orkestrasi request -> service, mapping DTO
  services/          aturan bisnis + transaksi (BEGIN/COMMIT) via pg
    └── dao/         SATU-SATUNYA tempat SQL ditulis
Redis/BullMQ
  queues/            Queue instance + job contract
  workers/           consumer per queue (network, olt-poll, whatsapp, billing, outbox-publisher)
  integrations/      mikrotik/, olt-snmp/, olts-ssh/, midtrans/, moota/, waba/
```

Aturan keras (lihat `.clinerules`):
- Controller **tidak** menulis SQL; DAO **tidak** punya aturan bisnis.
- Service tidak menerima `req`/`res`.
- Layer integrasi hanya dipanggil dari worker, bukan dari route.

## 4. ERD Ringkas (relasi wajib diketahui)

```
users 1─1 agents ──1 1 agent_wallets ──* wallet_transactions
  │                    │
  │                    └─* commission_logs *── invoices
  │
  ├─1 * customers ──1 1 plan(service_plans)
  │      │ ├──* invoices ──* invoice_items
  │      │ │      └──* payments
  │      │ │      └──1 1 invoice komisi (parent_invoice_id)
  │      │ ├──* network_action_jobs (perubahan state jaringan)
  │      │ ├──* isolation_suspensions / speed_boosts / data_usage_daily
  │      │ ├──* device_inventory (ONT/router terpasang)
  │      │ └──* trouble_tickets ──* work_orders
  │      └──1 optical_point(odp) ──1 odc ──1 pop ──1 olt ──* olt_ports
  │
  └─ staff users (technician, warehouse, finance)
```

### Kunci relasi yang sering salah
1. **`customers.agent_id`** → agen yang memiliki pelanggan (komisi recurring).
2. **`invoices.parent_invoice_id`** → HANYA diisi untuk `invoice_type='commission'`.
   CHECK `(invoice_type='commission') = (parent_invoice_id IS NOT NULL)` menjaganya.
3. **`optical_points`** = ODP (bukan ODC). `odcs` = distribution cabinet.
4. **`device_inventory`** = perangkat ber-serial (ONT/router); `consumables` = bahan
   habis pakai (kabel, patchcord, splitter). Ledger-nya berbeda tabel.
5. **`commission_logs.beneficiary_type`** → `agent` (service-owned) atau
   `referral_customer` (pelanggan perujuk, RT/RW Net lokal).

## 5. Alur Bisnis (urutan langkah + invariant)

### 5.1 Pendaftaran & Prorata (self-registration)
1. `POST /register` → `registrations_leads` (`source='web'`).
2. Service memanggil `SELECT * FROM fn_nearest_available_odp(lat, long, radius, 5)`.
3. Jika ada ODP dengan `port_free > 0`:
   - `UPDATE optical_points SET port_reserved = port_reserved + 1`
     (di dalam transaksi, `SELECT ... FOR UPDATE` pada baris ODP) → status `odp_assigned`.
4. Jika tidak ada (semua `port_used + port_reserved = port_capacity`):
   - status `waiting_list`, `waiting_since = now()`, `priority_queue_no` naik.
5. Setelah instalasi sukses: `port_reserved - 1`, `port_used + 1`, lead
   `installed`, `converted_customer_id` diisi, customer baru `active`.
   Jika gagal: `port_reserved - 1` (port dikembalikan).

**Invariant:** `port_used + port_reserved <= port_capacity` dijaga CHECK constraint.
Overbooking tidak mungkin, bahkan dengan dua request paralel (row lock).

### 5.2 Siklus Tagihan
```
Pendaftaran (tanggal T)
  ├─ invoice prorate: periode T..akhir bulan, is_prorated=TRUE
  │    → fn_proration_factor(T, akhir_bulan, min_proration_days)
  │    → subtotal = round(monthly_price * factor); ppn; total
  ├─ invoice installation (jika ada) → invoice_type='installation'
  └─ subscription_start_date = T, subscription_end_date = akhir bulan

Cron harian 01:00 (billing.generate)
  ├─ untuk customer active dengan subscription_end_date <= today + lead_days
  ├─ terbitkan invoice monthly (is_renewal=TRUE) periode bulan berikutnya
  └─ idempotent: UNIQUE (customer_id, invoice_type, billing_period_start) via cek
     SELECT sebelum insert + advisory lock per customer
```

**Aturan snapshot:** `plan_price_snapshot_idr`, `ppn_rate_percent`,
`customer_name_snapshot` diisi saat terbit; perubahan plan tidak mengubah invoice lama.

### 5.3 Pembayaran & Aktivasi (lihat detail di §6)
```
Webhook (Midtrans / Moota / Cekmutasi)
  → verifikasi signature → normalisasi payload → PaymentWebhookService.handle()
    TRANSAKSI:
      1. SELECT invoice FOR UPDATE
      2. dedupe payments (provider_transaction_id / sender_bank_ref)
      3. INSERT payments (settled)
      4. UPDATE invoices (paid, paid_at, paid_amount_idr, renewal_applied)
      5. validasi nominal + unique_code (khusus bank transfer)
      6. perpanjang customers.subscription_end_date  (renewal_applied=FALSE->TRUE)
      7. UPDATE customers.isolate_status='normal' + isolation_suspensions.ended_at
      8. INSERT commission_logs (+ wallet_transactions + agent_wallets) 2-pass:
           pass A: one_time / recurring ke agen/referral
           pass B: invoice komisi admin (settle pass B di transaksi kedua)
      9. INSERT outbox_events ('network.unisolate.requested' + 'notif.invoice_paid')
    COMMIT
  → HTTP 200 (publisher worker mengirim ke BullMQ)
```

### 5.4 Isolir & Janji Bayar (Grace Period)
- **Kandidat isolir** = `v_isolate_candidates` (aktif, `subscription_end_date < today`,
  punya invoice jatuh tempo, **bukan** dalam masa janji bayar).
- Setiap customer → satu `network_action_jobs(action_type='isolate')` dengan
  `idempotency_key='isolate:<customer_id>:<YYYYMMDD>'`.
- Worker memindahkan ke profile `ISOLIR` (`isolation_methods.mekanisme='pppoe_profile'`).
- **Janji Bayar:** customer menekan tombol → `promise_to_pay_date`,
  `promise_to_pay_until = now() + 24..48 jam`, `promise_to_pay_count+1`,
  `isolation_suspensions(suspension_kind='promise_to_pay', ends_at=...)`.
  - Cron `isolate` otomatis **melewati** customer yang dalam masa janji.
  - Cron `promise-expiry` menutup janji (`ended_at`, `end_reason='promise_expired'`)
    sehingga isolir berikutnya menangkapnya.
  - Jika bayar dalam masa janji: `end_reason='promise_paid'` + un-isolir.

### 5.5 Komisi Agen (2 lapis)
| Tipe | Kapan | Basis | Tujuan |
|---|---|---|---|
| `one_time` | Invoice instalasi lunas (atau transaksi pertama) | `service_plans.commission_onetime_idr` / `agents.komisi_onetime_idr` | `wallet_transactions(entry_type='commission_earned')` |
| `recurring` | Setiap invoice monthly lunas | `commission_recurring_idr` | idem |

- Saldo masuk `held_balance_idr` selama `agents.commission_hold_days`, lalu
  job `commission.release` memindahkannya ke `available_balance_idr`.
- Withdraw: `agent_withdrawals` (status `requested`→`approved`→`paid`) memotong
  `available_balance_idr` + `wallet_transactions(entry_type='withdrawal')`.
- Bayar tagihan pakai saldo: `payments(provider='agent_wallet')` +
  `wallet_transactions(entry_type='payment_applied', balance_effect='debit')`.

### 5.6 Migrasi MikroTik Secrets → FreeRADIUS (jalur siap)
`customers.pppoe_username` + `pppoe_password_encrypted` adalah sumber kebenaran.
Kontrak yang menjaga kompatibilitas:
1. Tidak ada kode yang menyimpan kredensial PPPoE di luar dua kolom itu.
2. `network_routers.router_role='bng'` memisahkan router yang menjalankan RADIUS.
3. Semua provisioning dikirim lewat `network_action_jobs`, sehingga implementasi
   `mikrotik//ppp/secret/add` bisa diganti `INSERT radcheck` tanpa mengubah service.
4. Status sesi sudah dinormalisasi di `pppoe_sessions`, yang juga dipakai RADIUS
   (`radacct` nanti dimigrasi ke tabel ini via view).

## 6. Kontrak Webhook Pembayaran

| Provider | Status lunas | Normalisasi | Idempotency key |
|---|---|---|---|
| Midtrans VA/QRIS | `transaction_status` ∈ (`settlement`,`capture`) & `fraud_status='accept'` | `order_id` = `invoice_number` | `transaction_id` |
| Moota | `mutation_type='CR'` | `amount` cocok `total + unique_code` | `mutation_id` |
| Cekmutasi | `type='CR'` | idem | `id` |
| Manual kasir | staff input | `provider='manual_cash'` | `payment_reference` |

Aturan yang diuji di `db/smoke-test.sql`:
- `ux_payments_provider_txn` menolak webhook ganda.
- `ux_payments_sender_bank_ref` menolak mutasi bank ganda.
- `ux_invoices_unique_code_active` menjamin kode unik aktif tidak bentrok.

**Pencocokan nominal transfer manual:**
```
target = invoice.total_idr + invoice.unique_code
cocok jika payment.amount_idr BETWEEN target-2 AND target+2   (±2 toleransi bank)
```
Jika tidak cocok → `payments.payment_status='pending'`, `reconciled_at IS NULL`,
masuk antrean rekonsiliasi manual (jangan auto-settle).

## 7. Peta Tabel → Modul (indeks cepat)

| Tabel | Modul | Catatan |
|---|---|---|
| `users` `roles` `role_permissions` `refresh_tokens` `audit_logs` | 1 | append-only audit |
| `service_plans` | 2 | sumber harga & komisi default |
| `invoices` `invoice_items` `payments` `payment_channels` | 2 | snapshot + idempotency |
| `agents` `agent_wallets` `wallet_transactions` `commission_logs` `agent_withdrawals` | 3 | saldo + ledger satu transaksi |
| `network_routers` `network_action_jobs` `pppoe_sessions` `isolation_suspensions` `speed_boosts` `data_usage_daily` | 4 | semua mutasi lewat worker |
| `olts` `olt_ports` `optical_power_readings` `ont_provisioning_requests` | 5 | poll SNMP + SSH |
| `pops` `odcs` `optical_points` `technician_zones` `registrations_leads` | 6 | kapasitas port |
| `trouble_tickets` `work_orders` `ticket_comments` `ticket_categories` | 7 | dedupe auto-ticket |
| `device_categories` `device_inventory` `device_movements` `warehouses` `consumables` `consumable_inventory` `inventory_action_types` | 7 | 2 ledger terpisah |
| `whatsapp_devices` `notification_templates` `whatsapp_message_logs` | 8 | idempotency `message_ref` |
| `outbox_events` | infra | jembatan DB→BullMQ |

## 8. OLT & Optical Monitoring

```
Cron per OLT (poll_interval_sec, default 900 dtk)
  → worker 'olt-poll' (concurrency 2 global, 1 per OLT)
  → SNMP GetBulk (community dari env, max_repetitions dari DB)
  → normalisasi: rx_power_dbm, tx_power_dbm, status
  → INSERT optical_power_readings (batch, 1 INSERT multi-row per OLT)
  → UPDATE customers.last_rx_power_dbm / last_optical_status (batch, hanya yang berubah)
  → deteksi breach: rx < -27.00 dBm  ATAU status = los
      → INSERT trouble_tickets (ticket_source='auto_monitoring',
         auto_created_rule='optical_los', dedupe_key='optical_los:<customer_id>')
      → dedupe dijaga unique index parsial (tiket open unik per dedupe_key)
      → outbox 'notif.ticket_created' → worker WhatsApp ke teknisi
```

Ambang batas berada di kode konfigurasi (`OPTICAL_RX_WARNING_DBM=-25`,
`OPTICAL_RX_CRITICAL_DBM=-27`), **bukan** hardcode di query. Nilai disalin ke
`evidence_snapshot_json` tiket agar bisa diaudit.

**ONT auto-provisioning:** `ont_provisioning_requests` → worker `olt-provision`
(SSH, concurrency 1 per OLT). Alur: autofind ONT by serial → bind ke `olt_port_id`
+ `ont_index` → set VLAN (`vlan_id`) → set PPPoE username → commit + online.
Idempotent: unique index `(olt_id, upper(serial))` untuk status queued/running.

## 9. Ticketing & Inventory

**Dedupe auto-ticket.** `ux_trouble_tickets_dedupe_open` mencegah dua tiket
terbuka dengan `dedupe_key` sama. Saat tiket resolved/closed, key bebas dipakai lagi.

**Dua ledger terpisah:**
| Ledger | Tabel | Sifat | Dipakai untuk |
|---|---|---|---|
| Aset ber-serial | `device_inventory` + `device_movements` | status per perangkat | ONT/router: gudang→teknisi→pelanggan→retur |
| Bahan habis pakai | `consumables` + `consumable_inventory` | running balance per gudang | kabel, patchcord, fast connector, splitter |

**Auto-potong stok:** `work_orders.consumables_used_json` diisi teknisi. Saat WO
`completed`, service dalam SATU transaksi:
1. `SELECT ... FOR UPDATE` baris consumable per gudang (cegah race),
2. hitung `stock_after_qty = stok_terakhir + (-qty)`,
3. `INSERT consumable_inventory (movement_type='out', qty_change=-qty)`
   (CHECK menolak `qty_change` positif untuk `out`),
4. jika stok < `stok_minimum` → outbox `notif.low_stock`.

**Dispatch:** WO dibuat dari tiket (`order_kind='repair'`) atau lead
(`order_kind='installation'`), ditugaskan ke `technician_id` berdasarkan
`technician_zones` (radius ODP) — bukan round-robin buta.

## 10. WhatsApp Gateway

- Outbound (H-3, H-1, resi, peringatan isolir, update tiket) →
  `whatsapp_message_logs` + job `whatsapp` (lihat `docs/queueing-architecture.md`).
- Idempotency: `message_ref` unik; retry tidak mengirim dua kali.
- Daily cap & rate per device: `whatsapp_devices.daily_limit`, `rate_per_minute`.
- Template: `notification_templates` (variabel `{{nama}}` dst), versi bahasa.
- Status callback provider meng-update `sent_at`/`delivered_at`/`read_at` via
  `provider_message_id` (unique per provider).

## 11. Anti-Pattern (jangan diulang)

| Anti-pattern | Mengapa salah | Gantinya |
|---|---|---|
| Loop `for` mikrotik di route handler | request timeout, CPU router spike | outbox + worker + chunk |
| Menghitung prorata di TS dengan `toFixed` | pembulatan beda-beda | `fn_proration_factor` + util `money.ts` |
| `UPDATE customers SET subscription_end_date = ...` dari client input | manipulasi tanggal | server-side `max(today, old_end)` |
| Menyimpan status bayar di 2 tempat (invoice & payment) tanpa sinkronisasi | data drift | invoice = sumber tagihan; payment = sumber uang masuk; invoice di-update dalam transaksi yang sama |
| `DELETE` invoice untuk membatalkan | hilang audit trail | `invoice_status='cancelled'` + `cancelled_at` |
| Menambah kolom `is_isolir` boolean baru | duplikasi state | pakai `isolate_status` + `isolation_suspensions` |
| Broadcast WA langsung saat request | provider rate-limit & ban nomor | tabel log + queue + limiter |
| Menulis `SELECT *` di DAO | memuat kolom JSONB besar | daftar kolom eksplisit |

### 11.1 JEBAKAN POSTGRESQL YANG SUDAH DITEMUKAN (WAJIB DIBACA)

Ditemukan lewat pengujian nyata pada **dua instance** PostgreSQL 16.15:

#### (a) Aritmetika "akhir bulan" — JANGAN pakai dua operator interval
```sql
-- SALAH (hasil 31 Jan, bukan 28 Feb):
date_trunc('month', DATE '2026-01-31'::timestamp) + INTERVAL '1 month' - INTERVAL '1 day'

-- SALAH (INTERVAL '1 month - 1 day' dievaluasi 30-1 = 29 hari):
date_trunc('month', DATE '2026-01-31'::timestamp) + INTERVAL '1 month - 1 day'

-- BENAR: satu operator interval, lalu kurangi 1 sebagai INTEGER pada DATE
(date_trunc('month', DATE '2026-01-31'::timestamp) + INTERVAL '2 month')::date - 1
-- => 2026-02-28
```
PostgreSQL menyusun ulang operator interval saat constant-folding, sehingga
hasil dua operator tidak deterministik. **Selalu** gunakan
`fn_renewal_end_date(base, n, today)` yang sudah diuji.

#### (b) `date_trunc('month', <date>)` menghasilkan `timestamptz`
Tanpa cast eksplisit, `date` dipromosikan ke `timestamp with time zone` dan bisa
bergeser oleh `timezone` sesi. **Selalu** tulis
`date_trunc('month', x::timestamp)` dan bandingkan dengan `DATE`.

#### (c) `now()` konstan di dalam satu transaksi
Test "updated_at berubah" harus memaksa nilai lama lalu memeriksa trigger
menimpanya — bukan membandingkan `now()` sebelum/sesudah.

#### (d) PL/pgSQL variable shadowing
Kolom hasil `SELECT ... INTO` yang namanya sama dengan variabel PL/pgSQL akan
**membuat statement tidak dieksekusi**. Beri nama kolom berbeda
(contoh `expected_date`, bukan `expected`).

## 12. Invariant Global (checklist review)

1. Uang tidak pernah float; `BIGINT` rupiah.
2. Setiap mutasi uang punya baris ledger (`payments` / `wallet_transactions` /
   `consumable_inventory` / `device_movements`).
3. Setiap mutasi state jaringan punya `network_action_jobs` + `outbox_events`.
4. Setiap webhook idempotent (unique index) dan aman di-retry.
5. `port_used + port_reserved <= port_capacity` untuk semua ODP.
6. Invoice = snapshot; tidak ada `UPDATE` pada `*_snapshot_idr` setelah terbit.
7. Append-only: `payments`, `wallet_transactions`, `commission_logs`(status only),
   `consumable_inventory`, `device_movements`, `audit_logs`, `whatsapp_message_logs`
   (status only).
8. Tidak ada secret di DB; kolom `*_ref` hanya nama env var.
9. Semua query aplikasi memakai parameter `$n`.
10. Setiap status string terdaftar di `.clinerules` §5 dan `db/init.sql`.

## 13. Perintah Validasi (wajib sebelum merge)

```bash
# 1. Skema dari nol (database bersih)
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/init.sql
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/smoke-test.sql          # 14 assertion
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/verify-functions.sql    # 6 assertion (prorata + renewal)
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/smoke-payment-flow.sql  # 8 assertion (alur webhook)
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/verify-service-sql.sql  # 16 statement

# 2. Idempotensi: jalankan init.sql dua kali, harus tanpa ERROR/WARNING
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/init.sql

# 3. TypeScript
npx tsc --noEmit

# 4. Test
npm test
```

## 14. Roadmap Teknis (tidak mengubah skema saat ini)

| Prioritas | Item | Catatan skema |
|---|---|---|
| P1 | Real-time dashboard (SSE/WebSocket) | tidak perlu tabel baru |
| P1 | Rekonsiliasi mutasi otomatis (Moota retry loop) | pakai `payments.reconciled_at` |
| P2 | FreeRADIUS AAA | `customers` sudah siap; `pppoe_sessions` jadi `radacct` view |
| P2 | TimescaleDB hypertable untuk `optical_power_readings` | auto-detect di `init.sql` |
| P3 | PostGIS aktif untuk query radius | kolom `geom` auto-dibuat bila ekstensi ada |
| P3 | Partisi `audit_logs` & `whatsapp_message_logs` per bulan | perlu migrasi baru |

## 15. Riwayat Dokumen

| Versi | Perubahan |
|---|---|
| 1.0 | Dokumen awal; DDL divalidasi pada PG 16.15 (47 tabel). |
