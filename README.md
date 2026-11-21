# RoyalNet — BSS/OSS ISP FTTH & RT/RW Net

Backend BSS/OSS enterprise untuk ISP FTTH dan RT/RW Net.
**Node.js + TypeScript + PostgreSQL (raw SQL via `pg`) + Redis/BullMQ. Tanpa ORM.**

| Komponen | Teknologi |
|---|---|
| HTTP API | Fastify / Express (TypeScript strict) |
| Database | PostgreSQL 16+, akses 100% raw SQL (`pg`), tanpa ORM |
| Message broker | Redis + BullMQ (worker dipisah dari proses HTTP) |
| Perangkat | MikroTik RouterOS API (CCR2004 / CRS326), OLT GPON C-Data / VSOL (SNMP + SSH) |
| Notifikasi | WhatsApp Gateway (Baileys / Wablas) |

## Dokumen Wajib Dibaca (urutan)

1. `.clinerules` — aturan baku project (guardrails, anti-halusinasi).
2. `docs/system-architecture.md` — **buku suci**: modul, alur bisnis, tabel, invariant.
3. `docs/roadmap.md` — **fase implementasi + Definition of Done per fase.**
4. `docs/agent-handoff.md` — prompt siap-tempel untuk agent AI (per fase).
5. `docs/project-structure.md` — peta folder & aturan layer.
6. `docs/queueing-architecture.md` — BullMQ, rate limiting per-router, outbox.

## Status Implementasi

> **Penting:** Seluruh **Fase 1 s/d Fase 10** pada `docs/roadmap.md` telah diselesaikan secara penuh:
> Backend Fastify + Raw SQL murni (`pg`), 47 tabel PostgreSQL 16 tervalidasi, BullMQ Outbox Publisher,
> MikroTik RouterOS anti-spike automation, OLT telemetry & auto-ticketing, Agent Wallet append-only,
> WhatsApp notification gateway, Observability metrics, dan Frontend Dashboard React 19 + Tailwind 4 (`royalnet`).

| Bagian | Status |
|---|---|
| Skema database (`db/init.sql` + 4 suite uji) | ✅ selesai & tervalidasi (47 tabel, 195 index, 409 constraints, 31 triggers) |
| Dokumen arsitektur & guardrails | ✅ selesai (`system-architecture.md`, `queueing-architecture.md`, `production-runbook.md`) |
| Backend foundation (Fase 1) | ✅ env/pool/logger/AppError/transaction/health |
| Auth / RBAC & Session Security (Fase 2) | ✅ scrypt hash, HS256 JWT, httpOnly cookie rotation, RBAC guard |
| Frontend Shell & Auth UI (`royalnet/`) | ✅ Login, App Shell, Navbar, Sidebar RBAC, In-Memory client |
| Pelanggan & Paket Layanan (Fase 3) | ✅ DAO, Service, Controller, Routes, UI Katalog & List Pelanggan |
| Billing & Invoice (Fase 4) | ✅ Snapshot harga, kalkulasi SQL prorata/renewal, unique code, InvoicesPage UI |
| Payments & Webhooks (Fase 5) | ✅ Midtrans/Moota/Cekmutasi/Manual, atomic TX, komisi pass-1/2, outbox, PaymentsPage UI |
| Outbox Publisher & BullMQ Worker (Fase 6) | ✅ FOR UPDATE SKIP LOCKED, lease/reclaim, retry backoff, FakeMikroTikTransport, NetworkPage UI |
| RouterOS Sandbox & Automation (Fase 7) | ✅ Probe `/system/resource/print`, isolate/unisolate/provision/mac_bind, reconciler, kill switch |
| Registrations, GIS, OLT, Ticketing, Inventory (Fase 8) | ✅ ODP nearest reservation, self-registration, work orders, device movements append-only, OLT auto-ticket, consumables deduction |
| Agent Wallet, Commission, Withdrawal (Fase 9) | ✅ Komisi hold->release, penarikan dana, approval/rejection, ledger append-only, audit saldo == ledger, AgentsPage UI |
| WhatsApp, Observability, Production Readiness (Fase 10) | ✅ Notification template, WA worker, system metrics, production runbook & deployment checklist |

## Struktur Repo

```
.clinerules                       # guardrails AI
.env.example                      # daftar env (TANPA nilai asli)
.gitignore                        # meng-ignore .env, node_modules, dist
docs/
  system-architecture.md          # buku suci
  roadmap.md                      # fase implementasi + DoD
  agent-handoff.md                # prompt siap-tempel untuk agent AI
  project-structure.md            # folder tree + layer rules
  queueing-architecture.md        # queue, rate limit, concurrency
db/
  init.sql                        # DDL kanonik (idempotent, tervalidasi)
  smoke-test.sql                  # 14 assertion perilaku skema
  verify-functions.sql            # 7 uji fungsi tanggal/uang (prorata, renewal)
  smoke-payment-flow.sql          # 9 uji end-to-end alur pembayaran
  verify-service-sql.sql          # 16 PREPARE validasi statement service
src/
  modules/payments/services/PaymentWebhookService.ts   # referensi pola
royalnet/                         # frontend React 19 + Vite (starter, Fase 2+)
```

## Setup

### 1. Environment

```bash
cp .env.example .env      # lalu isi nilainya
```

Variabel penting (contoh nama, **jangan** pakai nilai asli di repo):

```
DATABASE_URL=postgres://royalnet:secret@localhost:5432/royalnet
REDIS_URL=redis://localhost:6379
BUSINESS_TIMEZONE=Asia/Jakarta

# Kredensial perangkat disimpan sebagai NAMA env var di kolom *_ref,
# contoh: network_routers.api_password_ref = 'MIKROTIK_CORE_PASSWORD'
MIKROTIK_CORE_PASSWORD=...
OLT_CDATA_SNMP_COMMUNITY=...
OLT_CDATA_SSH_PASSWORD=...

MIDTRANS_SERVER_KEY=...
MIDTRANS_CLIENT_KEY=...
MOOTA_WEBHOOK_TOKEN=...
WABLAS_TOKEN=...

# Ambang optik (dBm)
OPTICAL_RX_WARNING_DBM=-25
OPTICAL_RX_CRITICAL_DBM=-27
```

### 2. Buat database & skema

```bash
createdb royalnet_dev
psql -v ON_ERROR_STOP=1 -d royalnet_dev -f db/init.sql
```

`db/init.sql` **idempotent** — aman dijalankan berulang.

### 3. Worker (proses terpisah dari HTTP)

```bash
npm run start            # HTTP API
npm run worker           # semua worker (dev)
npm run worker:network   # produksi: pemegang kredensial router
npm run worker:olt
npm run worker:whatsapp
```

## Blok Validasi (jalankan sendiri)

Ganti `$DB` dengan database Anda. Semua perintah memakai `-v ON_ERROR_STOP=1`
sehingga berhenti pada error pertama.

### A. Skema dari nol + idempotensi

```bash
# Ganti kredensial sesuai instance Anda (jangan hardcode di repo)
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=royalnet_dev
psql -c 'DROP DATABASE IF EXISTS royalnet_dev;' -c 'CREATE DATABASE royalnet_dev;'

# Jalankan 2x: keduanya harus exit 0 tanpa ERROR/WARNING
psql -v ON_ERROR_STOP=1 -f db/init.sql
psql -v ON_ERROR_STOP=1 -f db/init.sql
```

Hasil yang diharapkan (dari `v_schema_inventory`):

```
 table      | 47
 view       |  6
 index      | 195
 constraint | 409
 function   | 71
 trigger    | 31
```

### B. Uji perilaku skema & fungsi

```bash
psql -v ON_ERROR_STOP=1 -f db/smoke-test.sql          # 14 assertion runtime
psql -v ON_ERROR_STOP=1 -f db/verify-functions.sql    # 6 assertion (prorata + renewal, 2 timezone ekstrem)
psql -v ON_ERROR_STOP=1 -f db/smoke-payment-flow.sql  # 8 assertion (alur webhook end-to-end, ROLLBACK)
psql -v ON_ERROR_STOP=1 -f db/verify-service-sql.sql  # 16 statement service valid
```

Semua script berakhir dengan baris `=== ... LULUS ===` dan exit code 0.

### C. TypeScript

```bash
npm install
npx tsc --noEmit
```

## Yang Sudah Tervalidasi

**Bukti terakhir: 2026-11-10, PostgreSQL 16.15, database scratch.**

| Item | Status |
|---|---|
| `db/init.sql` dijalankan pada PostgreSQL 16.15 | exit 0, tanpa ERROR/WARNING |
| Idempotensi (init 2x) | exit 0 |
| 47 tabel / 195 index / 409 constraint / 31 trigger / 6 view / 71 function | dibuat |
| `smoke-test.sql` | exit 0 — 14 assertion runtime lulus |
| `verify-functions.sql` | exit 0 — 6 assertion lulus (termasuk `Pacific/Kiritimati` & `America/Sao_Paulo`) |
| `smoke-payment-flow.sql` | exit 0 — 8 assertion lulus (prorata → settle → renewal → un-isolir → komisi → outbox) |
| `verify-service-sql.sql` | exit 0 — 16 PREPARE valid terhadap skema |
| `PaymentWebhookService.ts` | `tsc --noEmit` strict lulus (terhadap stub `core/**` di direktori sementara) |

> **Belum diverifikasi:** backend runtime, worker, dan integrasi perangkat —
> ketiganya belum ada di repo. Lihat `docs/roadmap.md` Fase 1+.

## Catatan Penting (jebakan PostgreSQL yang sudah ditangani)

1. **Aritmetika tanggal prorata & renewal** — JANGAN tulis
   `+ INTERVAL '1 month' - INTERVAL '1 day'`; PostgreSQL menyusun ulang operator
   interval sehingga hasil bisa meleset. Pakai `fn_proration_factor()` dan
   `fn_renewal_end_date()` yang sudah diuji. Detail di `docs/system-architecture.md`.
2. **Uang = `BIGINT` rupiah**, tidak pernah `float`/`numeric` desimal.
3. **Kode unik transfer** hanya berlaku bila `invoice.payment_method='bank_transfer'`.
4. **Semua mutasi RouterOS lewat outbox → worker**, tidak dari route handler.
#   R o y a l N e t - R t - R w N e t - B a c k e n d  
 