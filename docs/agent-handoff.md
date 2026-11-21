# RoyalNet — Prompt Handoff untuk Agent AI

> Cara pakai: buka agen AI di mode **Act**, lalu tempel **blok A** + **blok fase**
> yang ingin dikerjakan. Satu fase per sesi. Jangan tempel dua fase sekaligus.

---

## A. PROMPT UTAMA (tempel di awal setiap sesi)

```
Kamu adalah Lead Backend Engineer untuk project RoyalNet — BSS/OSS ISP FTTH
dan RT/RW Net. Repo ini sudah punya pondasi skema database yang tervalidasi.

=== WAJIB DIBACA SEBELUM MENULIS KODE (jangan dilewati) ===
Baca berurutan, seluruhnya:
  1. .clinerules
  2. docs/system-architecture.md
  3. docs/roadmap.md
  4. docs/project-structure.md
  5. docs/queueing-architecture.md
  6. db/init.sql            (untuk memahami skema — JANGAN UBAH)
  7. README.md

Jika permintaan saya bertentangan dengan dokumen di atas, DOKUMEN YANG MENANG.
Beri tahu saya dan ajukan pertanyaan, jangan improvisasi.

=== ATURAN MUTLAK (pelanggaran = pekerjaan ditolak) ===
1. Database HANYA lewat `pg` (node-postgres) dengan raw SQL parameterized
   ($1, $2, ...). DILARANG: Prisma, TypeORM, Sequelize, Knex, Drizzle,
   MikroORM, atau query builder apa pun.
2. DILARANG mengubah db/init.sql. Butuh kolom/tabel baru? Ajukan migrasi di
   db/migrations/ dan MINTA IZIN dulu.
3. Uang selalu BIGINT rupiah. Dilarang float/numeric desimal untuk uang.
4. DILARANG membaca, mencetak, menyalin, atau meng-commit file `.env`.
   Jangan pernah menampilkan DATABASE_URL atau nilai secret di output.
5. DILARANG menjalankan DDL/DML ke database yang bukan database uji disposable.
   Database di `.env` milik saya — jangan di-drop, truncate, atau diisi.
6. Tidak ada mutasi RouterOS/OLT di jalur HTTP request. Semua lewat
   outbox_events → BullMQ worker.
7. Layer: routes → controller → service → dao. Controller tidak menulis SQL.
   Service tidak menerima req/res. Tidak ada `SELECT *` di kode produksi.
8. TypeScript strict. Dilarang `any`. Gunakan interface Row per DAO.
9. Frontend HANYA di folder royalnet/. Jangan taruh logika bisnis, SQL, atau
   perhitungan uang di frontend.
10. Kerjakan SATU FASE saja. JANGAN lanjut ke fase berikutnya tanpa persetujuan.

=== VAKSIN ANTI-HALUSINASI (wajib) ===
- Jangan mengarang nama tabel/kolom. Cek dulu di db/init.sql dengan grep.
- Jangan mengklaim "sudah selesai" tanpa output nyata. Jika belum dijalankan,
  tulis "BELUM DIVERIFIKASI".
- Jangan mengklaim angka (jumlah baris, hasil tes) tanpa menjalankannya.
- Sebelum menambah dependency baru: sebutkan alasan dan minta izin.

=== KERJAKAN SEKARANG ===
FASE N — <nama fase>

<tempel scope + DoD fase dari docs/roadmap.md di sini>

=== LAPORAN WAJIB DI AKHIR (format ini) ===
1. **File dibuat/diubah** — path + 1 baris alasan.
2. **Bukti eksekusi** — perintah + output nyata (tempel apa adanya; jangan
   diringkas bila ada error).
3. **Yang belum selesai / sengaja ditunda** — jujur.
4. **Risiko & asumsi** — mis. "belum diuji dengan Redis nyata".
5. **Rekomendasi fase berikutnya** — JANGAN dikerjakan, hanya usulan.
```

---

## B. PROMPT FASE 0 — Audit (READ-ONLY)

```
FASE 0 — Audit Repo & Keputusan Arsitektur (READ-ONLY).

Tugas (JANGAN mengedit file apa pun):
1. Baca seluruh dokumen CORE di .clinerules §0.
2. Laporkan kondisi nyata: file backend yang ada, file yang HILANG padahal
   diimpor (mis. src/core/**), status package.json, isi royalnet/, dan apakah
   .gitignore benar meng-ignore .env (cek pola, JANGAN tampilkan isi .env).
3. Verifikasi klaim DDL: jalankan keempat suite SQL ke database uji
   DISPOSABLE:
     - db/smoke-test.sql
     - db/verify-functions.sql
     - db/smoke-payment-flow.sql
     - db/verify-service-sql.sql
   JANGAN memakai database yang ada di .env. Jika kamu tidak bisa membuat
   database disposable, JANGAN jalankan apa pun — laporkan sebagai blocker.
4. Bandingkan PaymentWebhookService.ts dengan skema; catat setiap drift.
5. Hitung ulang objek skema lewat v_schema_inventory dan bandingkan dengan
   klaim di README (47 tabel / 195 index / 409 constraint / 31 trigger /
   6 view / 71 function).

Output: tabel EXISTING / MISSING / RISKY, rekomendasi stack backend
(Fastify vs Express) + alasan teknis, dan urutan fase yang kamu usulkan.
Berhenti dan tunggu persetujuan saya.
```

---

## C. PROMPT FASE 1 — Backend Foundation

```
FASE 1 — Backend Foundation yang Bisa Dijalankan.

Scope (jangan melebar):
- package.json + tsconfig.json strict (strict, noUncheckedIndexedAccess,
  noUnusedLocals). Scripts: dev, build, start, typecheck, test, worker.
- src/config/env.ts — validasi env fail-fast, TANPA mencetak nilai.
- src/core/logger.ts — JSON logger + request_id + redaction untuk key yang
  mengandung password|secret|token|key.
- src/core/errors/AppError.ts + errorCodes.ts.
- src/core/database/pool.ts — satu Pool, max <= 20, graceful shutdown.
- src/core/database/transaction.ts — withTransaction (BEGIN/COMMIT/ROLLBACK/
  release, tipe PoolClient).
- src/core/http/requestContext.ts — request_id.
- src/app.ts + src/server.ts + /health/live + /health/ready
  (ready: SELECT 1 dengan timeout 2s).
- .env.example lengkap tanpa nilai asli.
- Unit test TANPA DB nyata: env validation (termasuk env hilang), mapping
  error ke HTTP status, health route, dan withTransaction dengan fake client
  (commit, rollback, release terpanggil).

DILARANG di fase ini: routes bisnis, BullMQ worker, mengubah db/init.sql,
menyentuh royalnet/.

DoD yang harus BUKTIKAN dengan output nyata:
- npx tsc --noEmit -> exit 0
- npm test -> semua lulus
- npm run build -> exit 0
- server jalan; GET /health/live -> 200; /health/ready -> 200 atau 503 beralasan
- tidak ada secret tercetak di log maupun output tes
```

---

## D. PROMPT FASE 2 — Auth + Shell Frontend

```
FASE 2 — Auth/RBAC backend + shell frontend.

Backend:
- DAO kolom eksplisit untuk users, roles, role_permissions, refresh_tokens.
- Service: login, refresh dengan ROTASI token + deteksi reuse, logout.
- Endpoint: POST /auth/login, POST /auth/refresh, POST /auth/logout,
  GET /auth/me.
- Permission guard dari role_permissions.
- audit_logs untuk login sukses/gagal (append-only — jangan UPDATE/DELETE).

Frontend (HANYA di royalnet/):
- Hapus halaman counter starter Vite.
- Login page, app shell, navigasi berbasis role, route guard.
- API client bertipe di royalnet/src/api/ (bukan axios tersebar di komponen).
- WAJIB menjelaskan keputusan penyimpanan token (localStorage vs httpOnly
  cookie + CSRF) beserta alasan. Jangan diam-diam mewarisi localStorage dari
  starter.

DoD: test login sukses/gagal, refresh rotation, token reuse ditolak, 401/403;
UI login -> shell berjalan terhadap API lokal; tidak ada token di console.
```

---

## E. PROMPT FASE 3 — Customer & Service Plan

```
FASE 3 — Customer & Service Plan.

Backend:
- DAO + service untuk customers dan service_plans. Kolom eksplisit (no SELECT *).
- Pagination berbatas (limit maksimum), filter, validasi input.
- Status hanya nilai yang sah menurut CHECK constraint di db/init.sql.
- JANGAN ekspos pppoe_password_encrypted, nik, data bank, raw payload di
  response default.

Frontend (royalnet/): daftar + detail customer, manajemen plan.

DoD: test CRUD, status invalid ditolak, authorization per role, dan test yang
membuktikan field sensitif TIDAK muncul di JSON response.
```

---

## F. PROMPT FASE 4 — Billing & Invoice

```
FASE 4 — Billing & Penerbitan Invoice.

Backend:
- Snapshot saat terbit: plan_price_snapshot_idr, ppn_rate_percent,
  customer_name_snapshot, customer_code. Snapshot TIDAK PERNAH di-refresh.
- Prorata HANYA lewat fn_proration_factor(). Renewal HANYA lewat
  fn_renewal_end_date(). DILARANG menulis rumus tanggal sendiri di TypeScript.
- unique_code hanya untuk payment_method='bank_transfer'.
- Pembulatan uang lewat satu util money.ts (Math.round, bukan toFixed string).
- Idempotency: satu customer tidak boleh punya 2 invoice untuk
  (invoice_type, billing_period_start) yang sama.

Frontend (royalnet/): daftar/detail invoice, filter status & tanggal.

DoD:
- test prorata: 31 hari, 28 hari, 29 hari (kabisat), periode penuh (factor 1.0),
  dan min_proration_days.
- test renewal: 31 Jan +1 -> 28 Feb; 29 Feb +12 -> 28 Feb; tanggal lampau
  dihitung dari hari ini.
- test idempotensi penerbitan invoice.
```

---

## G. PROMPT FASE 5 — Payment Webhook (paling berisiko)

```
FASE 5 — Payments & Webhook (tanpa provider production).

Struktur: PaymentWebhookController -> PaymentWebhookService ->
PaymentWebhookDao -> providers/*Normalizer.

Urutan WAJIB dalam SATU transaksi:
 1. verifikasi signature (gagal -> 401, tanpa side effect)
 2. normalisasi payload provider
 3. dedupe by provider_transaction_id / sender_bank_ref
 4. SELECT ... FOR UPDATE pada invoice + customer
 5. INSERT payments
 6. UPDATE invoice (partial/paid; renewal_applied = TRUE bila full)
 7. perpanjang subscription_end_date bila invoice.is_renewal
 8. buka isolir + tutup isolation_suspensions
 9. komisi + ledger wallet (satu transaksi, FOR UPDATE wallet)
10. INSERT outbox_events
11. COMMIT

WAJIB DIPERBAIKI juga — tercatat di docs/roadmap.md bagian "Temuan penting":
 (a) distributeCommission() memakai this.deps.pool DI LUAR transaction client
     -> harus memakai client transaksi yang sama.
 (b) ON CONFLICT dengan ekspresi COALESCE(...) -> verifikasi arbiter index
     benar-benar cocok; jika tidak, ubah pendekatan (cek-lalu-insert dengan
     unique index sederhana + tangani unique_violation).
 (c) Invoice komisi pass-2 (parent_invoice_id) belum diimplementasi ->
     implementasikan ATAU nyatakan eksplisit belum dikerjakan.
 (d) Pencocokan nominal -> pastikan tipe & toleransi jelas, jangan
     membandingkan string.

DILARANG memanggil API provider sungguhan. Gunakan fixture/fake.

DoD: test signature invalid, duplikat, nominal kurang (partial), nominal lebih
(overpaid), webhook paralel (tidak double-renew), rollback bersih, dan semua
statement lolos db/verify-service-sql.sql.
```

---

## H. PROMPT FASE 6 — Outbox + BullMQ

```
FASE 6 — Outbox Publisher & BullMQ (integrasi palsu).

- Redis/BullMQ connection, definisi queue (network, olt-poll, whatsapp,
  billing, commission), job contract bertipe.
- Publisher: FOR UPDATE SKIP LOCKED, lease/reclaim, retry+backoff, dedupe,
  dead-letter, graceful shutdown.
- Worker `network` memakai FAKE MikroTik transport (belum sentuh perangkat).

DoD: Redis mati -> event tetap 'pending' di DB; Redis hidup -> terpublish
TEPAT SEKALI tanpa duplikat. Test crash sebelum & sesudah enqueue.
```

---

## I. PROMPT FASE 7 — RouterOS Sandbox

```
FASE 7 — RouterOS Sandbox & Network Automation.

- Mulai dari capability probe READ-ONLY (/system/resource/print).
- Worker: serialisasi per-router, rate limit dari network_routers.*,
  satu sesi API per job (logout di finally), baca state sebelum menulis,
  retry idempotent, reconciler, kill switch.
- Aksi: isolate, unisolate, provision, mac_bind.

DoD:
- 0 pemanggilan RouterOS dari route/controller/service (buktikan dengan
  grep / import graph).
- concurrency per router <= max_concurrent_jobs.
- lab test isolate/unisolate pada router yang saya nyatakan aman.
JANGAN menyentuh perangkat produksi tanpa persetujuan eksplisit saya.
```

---

## J. PROMPT FASE 8–10 — Modul Operasional & Produksi

```
FASE 8 — Registrations, GIS, OLT, Ticketing, Inventory.
Kerjakan SATU sub-fase per sesi, berurutan:
 8a. ODP selection + reservasi kapasitas (FOR UPDATE; invariant
     port_used + port_reserved <= port_capacity).
 8b. Lead -> waiting list -> dispatch -> work_orders.
 8c. device_inventory + device_movements (append-only).
 8d. Ticket lifecycle + dedupe_key + consumable_inventory.
 8e. SNMP polling read-only -> threshold -> auto-ticket.
 8f. OLT provisioning (lab saja, lewat worker).
DoD 8a: test 2 request paralel TIDAK menyebabkan overbooking port.

--- (sesi terpisah) ---

FASE 9 — Agent Wallet, Commission, Withdrawal.
- Ledger append-only; SELECT ... FOR UPDATE pada agent_wallets.
- Idempotent commission key; hold -> release; withdrawal approval.
- Bila skema kurang memadai: STOP dan ajukan migrasi. Jangan ubah init.sql.
- DoD: test debit/credit paralel, settlement duplikat, reversal, withdrawal;
  saldo wallet == jumlah ledger.

--- (sesi terpisah) ---

FASE 10 — WhatsApp, Observability, Production Readiness.
- Template + outbox + per-device limit + daily cap + opt-out (provider mock).
- Metrics, alert, backup/restore drill, deployment checklist, security review.
- Frontend: accessibility, responsive QA, error/empty state.
- DoD: runbook + rollback plan + secret audit + load test report +
  backup restore proof. TANPA broadcast massal ke nomor nyata.
```

---

## K. PROMPT REVIEW (tempel setelah agent selesai satu fase)

```
Review pekerjaanmu sendiri untuk fase yang baru selesai. JANGAN menulis fitur
baru. Periksa dan laporkan:

1. Ada SQL yang menyisipkan variabel lewat template literal (${...})
   alih-alih parameter $n? Tunjukkan file & baris.
2. Ada `SELECT *` di kode produksi?
3. Ada `any` di TypeScript?
4. Ada nilai uang yang bukan BIGINT?
5. Ada rumus tanggal prorata/renewal yang ditulis ulang di TypeScript
   alih-alih memakai fn_proration_factor / fn_renewal_end_date?
6. Ada pemanggilan MikroTik/OLT dari route/controller/service?
7. Ada secret yang tercetak di log/error/response?
8. Transaksi multi-tabel sudah BEGIN/COMMIT/ROLLBACK + release?
9. Klaim "selesai" di laporanmu benar-benar didukung output tes?

Untuk setiap temuan: file, baris, tingkat bahaya, usulan perbaikan.
Jangan memperbaiki otomatis — tunggu persetujuan saya.
```

---

## L. PROMPT DEBUG (kalau agent macet atau hasilnya salah)

```
Berhenti menulis kode baru. Lakukan ini:

1. Tulis ulang GEJALA spesifik: apa yang diharapkan, apa yang terjadi,
   pesan error persis.
2. Tulis 3 hipotesis penyebab, lalu buktikan/bantah satu per satu dengan
   perintah minimal (bukan menebak).
3. Baca dulu kode terkait dan db/init.sql sebelum menyimpulkan.
4. Jika penyebabnya di luar wewenangmu (mis. skema kurang), STOP dan ajukan
   pertanyaan — jangan improvisasi mengubah db/init.sql.
5. Setelah akar masalah ditemukan, usulkan perbaikan minimal + test regresi
   yang mencegah bug itu kembali. Tunggu persetujuan.
```

---

## M. Yang TIDAK perlu Anda berikan ke agent

| Jangan diberikan | Alasan |
|---|---|
| Isi `db/init.sql` (2453 baris) | Agent membacanya sendiri; menempel berisiko terpotong |
| Isi `.env` | **Jangan pernah.** Secret tidak boleh masuk prompt/log |
| Seluruh roadmap sekaligus | Cukup sebut `docs/roadmap.md` + tempel 1 fase |
| Deskripsi/screenshot starter Vite | Tidak relevan untuk backend |
| Angka/hasil tes karangan Anda | Agent akan menganggapnya fakta |

---

## N. Checklist Anda sebelum memulai sesi dengan agent

- [ ] `.gitignore` sudah ada dan meng-ignore `.env` (sudah dibuat).
- [ ] Database uji **disposable** tersedia; database `.env` tidak dipakai untuk uji.
- [ ] Anda sudah memilih **satu** fase untuk sesi ini.
- [ ] Agent berada di mode **Act** (bukan Plan), agar bisa menulis file.
- [ ] Anda siap menolak pekerjaan tanpa output tes nyata.
- [ ] Ingat: **satu fase, satu sesi, satu laporan.**

---

## O. Ringkasan Alur yang Disarankan

```
Sesi 1  : Blok A + Blok B  (Fase 0, read-only)   -> Anda setujui
Sesi 2  : Blok A + Blok C  (Fase 1)              -> review dengan Blok K
Sesi 3  : Blok A + Blok D  (Fase 2)
Sesi 4  : Blok A + Blok E  (Fase 3)
Sesi 5  : Blok A + Blok F  (Fase 4)
Sesi 6  : Blok A + Blok G  (Fase 5)              -> paling kritis, review ketat
Sesi 7  : Blok A + Blok H  (Fase 6)
Sesi 8+ : Blok A + Blok I/J (Fase 7 .. 10)
```
