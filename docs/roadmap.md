# RoyalNet — Roadmap Implementasi Bertahap

> **Tujuan:** memastikan agent AI membangun produk **bertahap dan runnable**,
> bukan scaffold besar yang tidak teruji. Satu fase = satu sesi = satu laporan.
>
> **Source of truth:** `.clinerules`, `docs/system-architecture.md`,
> `docs/project-structure.md`, `docs/queueing-architecture.md`, lalu `db/init.sql`.
> Jika roadmap bertentangan dengan dokumen CORE, **dokumen CORE menang**.

## Status Awal Repo (snapshot: 2026-11-10)

### Backend foundation yang SUDAH ADA

| Item | Status |
|---|---|
| `db/init.sql` | 47 tabel, 195 index, 409 constraint, 31 trigger, 6 view, 71 function. Idempotent, tervalidasi PG 16.15 |
| `db/smoke-test.sql` | 14 assertion runtime (perilaku skema) |
| `db/verify-functions.sql` | 6 assertion runtime (prorata + renewal, termasuk 2 timezone ekstrem) |
| `db/smoke-payment-flow.sql` | 8 assertion runtime (alur webhook end-to-end) |
| `db/verify-service-sql.sql` | 16 PREPARE (statement service valid) |
| `.clinerules` | Guardrails + jebakan PostgreSQL |
| `docs/*.md` | 3 dokumen arsitektur |
| `README.md` | Setup + blok validasi |

### Backend yang BELUM ADA (harus dibangun)

- `package.json`, `tsconfig.json` → **belum ada**. Tidak ada runtime backend.
- `src/core/**` (pool, logger, AppError, transaction) → **belum ada**. File
  `PaymentWebhookService.ts` mengimpor path ini tetapi targetnya belum dibuat.
- Tidak ada routes, controllers, DAOs, workers, queue, integrations.

### Frontend yang SUDAH ADA

| Item | Status |
|---|---|
| `royalnet/` | Starter **React 19 + Vite 8 + Tailwind 4** |
| `royalnet/src/App.tsx` | Masih halaman counter starter Vite — belum ada UI RoyalNet |
| `royalnet/src/api/client.ts` | Axios client ke `VITE_API_URL`, token dari localStorage |
| Dependency | `axios`, `react`, `react-dom`, `vite`, `tailwindcss`, `oxlint`, `typescript` |

> ⚠️ `client.ts` menyimpan token di `localStorage`. Ini **belum keputusan final** —
> wajib direview threat model di Fase 2.

### Environment / Secrets

- `.env` di root **sudah ada** dan berisi `DATABASE_URL` dengan password.
- `.gitignore` sudah dibuat dan meng-ignore `.env`.
- Kredensial perangkat/payment di `.env` masih dikomentari (`#`) — belum aktif.

### ⚠️ Temuan penting: `PaymentWebhookService.ts`

File ini adalah **contoh pola**, bukan kode production-ready. Masalah yang harus
diperbaiki saat diformalkan di Fase 5:

1. Method `distributeCommission()` memakai `this.deps.pool.query()` **di luar**
   transaction client → tidak konsisten dengan transaksi induk.
2. `dao.insertCommission()` memakai `ON CONFLICT (invoice_id, beneficiary_type,
   COALESCE(...), commission_type)`. Harus diverifikasi sintaksnya benar
   (arbiter expression index dengan `COALESCE` butuh ekspresi identik).
3. Pembuatan **invoice komisi** (pass-2 dengan `parent_invoice_id`) belum
   diimplementasi — hanya `commission_logs` + ledger.
4. `reconcileByAmount()` memakai `TO_CHAR`-free string compare berkoma — perlu
   dipastikan presisi `numeric` vs `bigint`.

## Prinsip Eksekusi (WAJIB dipatuhi agent)

1. **Satu fase per sesi.** Jangan mengerjakan dua fase sekaligus.
2. Mulai setiap fase dengan **inspect aktual**, bukan asumsi: baca file, cek
   `git status`, cek script yang ada, jalankan `npx tsc --noEmit` baseline.
3. Fase awal harus menghasilkan backend yang **bisa di-start dan di-health-check**
   tanpa Redis, MikroTik, OLT, atau payment provider aktif.
4. Semua API bisnis: `routes → controller → service → DAO`. DB hanya `pg` raw
   parameterized SQL. **Tidak ada ORM / query builder.**
5. Mutasi RouterOS/OLT **tidak pernah** di HTTP request. Harus lewat
   `outbox_events → publisher → worker`.
6. UI hanya di `royalnet/`, dan hanya setelah kontrak API fase terkait disepakati.
7. **Jangan pernah** membaca/mencetak/meng-commit `.env`.
8. Jangan jalankan DDL ke database non-disposable.
9. Akhiri setiap fase dengan laporan bukti + rekomendasi fase berikutnya
   (tanpa mengerjakannya).

---

## FASE 0 — Audit Repo & Keputusan Arsitektur (READ-ONLY)

**Tujuan:** agent memahami kondisi nyata sebelum menulis kode.
**Dilarang:** mengedit file apa pun.

**Aktivitas:**
1. Baca seluruh Graphify map (`.clinerules` §0).
2. Periksa: `git status`, `.gitignore`, ada/tidaknya `package.json`,
   versi Node/npm, isi `src/`, isi `royalnet/`.
3. Verifikasi klaim DDL: jalankan 4 suite SQL ke **DB disposable**
   (bukan DB yang ada di `.env`), laporkan hasil nyata.
4. Bandingkan `PaymentWebhookService.ts` dengan `db/init.sql` — catat drift.
5. Cek apakah `.env` benar-benar ter-ignore (tanpa menampilkan isinya).

**Output wajib:** tabel `EXISTING / MISSING / RISKY`, keputusan stack
(Fastify vs Express + alasan), urutan fase, dan 1 pertanyaan bila ada blocker.

**DoD:** user menyetujui rencana. Tidak ada file berubah.

---

## FASE 1 — Backend Foundation yang Bisa Dijalankan

**Scope:** bootstrap backend saja. Belum ada domain bisnis.

**Deliverable:**
1. `package.json` + `tsconfig.json` strict (`strict`, `noUncheckedIndexedAccess`,
   `noUnusedLocals`).
2. Scripts: `dev`, `build`, `start`, `typecheck`, `test`, `worker`.
3. `src/config/env.ts` — validasi env **fail-fast**, tidak mencetak secret.
   Wajib validasi `NODE_ENV`, `PORT`, `BUSINESS_TIMEZONE`, `DATABASE_URL`;
   `REDIS_URL` opsional di fase ini.
4. `src/core/logger.ts` — JSON logger, `request_id`, redaction otomatis untuk
   key yang mengandung `password|secret|token|key`.
5. `src/core/errors/AppError.ts` + `errorCodes.ts` — `code` string stabil,
   `httpStatus`, `details`.
6. `src/core/database/pool.ts` — satu `pg.Pool`, `max` ≤ 20, graceful shutdown.
7. `src/core/database/transaction.ts` — `withTransaction(fn)` dengan
   BEGIN/COMMIT/ROLLBACK/release.
8. `src/core/http/requestContext.ts` — `request_id` dari header atau UUID.
9. `src/app.ts` + `src/server.ts` — server + `/health/live` dan `/health/ready`
   (ready: `SELECT 1` bounded 2s).
10. `.env.example` — semua variabel, **tanpa nilai asli**.
11. Unit test tanpa DB nyata: env validation (termasuk kasus hilang),
    error → HTTP status, health route, `withTransaction`
    (commit/rollback/release) dengan fake client.

**DILARANG:** routes bisnis, worker BullMQ, mengubah `db/init.sql`,
menyentuh `royalnet/`.

**DoD (bukti nyata):**
- `npx tsc --noEmit` → exit 0
- `npm test` → lulus
- `npm run build` → exit 0
- `GET /health/live` → 200; `/health/ready` → 200 atau 503 dengan alasan
- Tidak ada secret di log/output

---

## FASE 2 — Auth / RBAC + Shell Frontend

**Backend:**
- DAO: `users`, `roles`, `role_permissions`, `refresh_tokens` (kolom eksplisit).
- Service: login, refresh (rotasi token + deteksi reuse), logout, hashing.
- Endpoint: `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`,
  `GET /auth/me`.
- Permission guard dari `role_permissions` / `roles.permissions_json`.
- `audit_logs` untuk login sukses/gagal.

**Frontend (`royalnet/`):**
- Hapus halaman counter starter.
- Login, layout, navigasi berbasis role, route guard.
- API client bertipe di `royalnet/src/api/` (bukan axios tersebar).
- **Keputusan token storage** (localStorage vs httpOnly cookie + CSRF) wajib
  disertai alasan di komentar — jangan warisi default starter.

**DoD:** test login/refresh-rotation/token-reuse/403/401; UI login → shell
berjalan; tidak ada token di console.

---

## FASE 3 — Customer & Service Plan

**Backend:** DAO + service `customers` & `service_plans`; pagination berbatas,
filter, validasi; status hanya nilai CHECK yang sah.
**Jangan ekspos** `pppoe_password_encrypted`, `nik`, data bank, payload mentah.

**Frontend:** daftar + detail customer, manajemen plan.

**DoD:** test CRUD, validasi status invalid ditolak, authorization per role,
field sensitif tidak bocor di JSON. Tidak ada `SELECT *`.

---

## FASE 4 — Billing & Penerbitan Invoice

**Backend:**
- Snapshot invoice (`plan_price_snapshot_idr`, `ppn_rate_percent`,
  `customer_name_snapshot`, `customer_code`), penomoran, due date.
- Prorata **hanya** `fn_proration_factor()`. Renewal **hanya**
  `fn_renewal_end_date()`. Dilarang menulis rumus tanggal baru.
- `unique_code` hanya untuk `payment_method='bank_transfer'`.
- Uang `BIGINT`; pembulatan lewat satu util `money.ts`.
- Idempotency: satu customer tidak boleh punya 2 invoice untuk
  `(invoice_type, billing_period_start)` sama.

**Frontend:** daftar/detail invoice, filter status & tanggal.

**DoD:** test prorata (31/28/29 hari, periode penuh = 1.0, `min_proration_days`);
test renewal (31 Jan +1 → 28 Feb; 29 Feb +12 → 28 Feb; tanggal lampau → hari ini);
test idempotensi penerbitan.

---

## FASE 5 — Payments & Webhook (tanpa provider production)

**Backend:**
- Pisahkan: `PaymentWebhookController` → `PaymentWebhookService` →
  `PaymentWebhookDao` → `providers/*Normalizer`.
- Urutan wajib (satu transaksi):
  1. verifikasi signature
  2. normalisasi payload
  3. dedupe `provider_transaction_id` / `sender_bank_ref`
  4. kunci invoice + customer `FOR UPDATE`
  5. catat `payments`
  6. update invoice (partial/paid, `renewal_applied`)
  7. perpanjang langganan bila invoice renewal
  8. buka isolir + tutup `isolation_suspensions`
  9. komisi + ledger wallet
  10. tulis `outbox_events`
  11. COMMIT
- **Perbaiki 4 masalah** yang tercatat di "Temuan penting" bagian atas.
- Provider diuji dengan fixture/fake; **tanpa** panggilan jaringan nyata.

**DoD:** signature invalid → 401 tanpa side effect; duplikat idempotent;
nominal kurang → `partial`; lebih → `overpaid`; webhook paralel tidak
double-renew; rollback saat error bersih. Semua SQL lolos
`db/verify-service-sql.sql`.

---

## FASE 6 — Outbox Publisher & BullMQ (integrasi palsu)

- Connection Redis/BullMQ, queue bernama, job contract bertipe.
- Publisher: `FOR UPDATE SKIP LOCKED`, lease/reclaim, retry+backoff, dedupe,
  dead-letter, graceful shutdown.
- Worker `network` memakai **fake MikroTik transport**.

**DoD:** Redis mati → event tetap `pending`; Redis hidup → terpublish tepat
sekali tanpa duplikat. Test crash sebelum & sesudah enqueue.

---

## FASE 7 — RouterOS Sandbox & Network Automation

- Capability probe **read-only** dulu (`/system/resource/print`).
- Worker: serialisasi per-router, rate limit dari `network_routers.*`,
  satu sesi API per job (logout di `finally`), baca-state-sebelum-tulis,
  retry idempotent, reconciler, kill switch.
- Aksi: `isolate`, `unisolate`, `provision`, `mac_bind`.

**DoD:** lab test; **0** pemanggilan RouterOS dari route/controller/service
(dibuktikan lewat grep/import graph); concurrency per router ≤
`max_concurrent_jobs`.

---

## FASE 8 — Registrations, GIS, OLT, Ticketing, Inventory

Kerjakan **berurutan**, satu sub-fase per sesi:
1. ODP selection + reservasi kapasitas (`FOR UPDATE`, invariant
   `port_used + port_reserved <= port_capacity`).
2. Lead → waiting list → dispatch → `work_orders`.
3. `device_inventory` + `device_movements` (append-only).
4. Ticket lifecycle + `dedupe_key` + `consumable_inventory`.
5. SNMP polling read-only → threshold → auto-ticket.
6. OLT provisioning **hanya di lab**, lewat worker.

**DoD:** test race kapasitas ODP (2 request paralel tidak overbooking),
ledger stok konsisten, dedupe tiket, data OLT simulasi.

---

## FASE 9 — Agent Wallet, Commission, Withdrawal

- Ledger append-only, `SELECT ... FOR UPDATE` wallet, idempotent commission key,
  hold → release, withdrawal approval.
- Bila skema kurang: **STOP**, ajukan migrasi (jangan ubah `init.sql`).

**DoD:** test debit/credit paralel, settlement duplikat, reversal, withdrawal.
Saldo wallet == jumlah ledger.

---

## FASE 10 — WhatsApp, Observability, Production Readiness

- Template + outbox + per-device limit + daily cap + opt-out; provider mock.
- Metrics, alert, backup/restore drill, deployment checklist, security review,
  load test.
- Frontend: accessibility, responsive QA, error/empty state, contract test.

**DoD:** runbook + rollback plan + secret audit + load test report +
backup restore proof. Tidak ada broadcast massal tanpa izin.

---

## Matriks Ketergantungan Fase

```
F0 ──► F1 ──► F2 ──► F3 ──► F4 ──► F5 ──► F6 ──► F7
                                                │
                                                └──► F8 ──► F9 ──► F10
```

Aturan keras:
- **F5 tidak boleh mulai sebelum F1 selesai** (butuh pool, AppError, transaction).
- **F7 tidak boleh mulai sebelum F6 selesai** (butuh outbox publisher).
- **F2 frontend tidak boleh mulai sebelum kontrak API auth disepakati.**
