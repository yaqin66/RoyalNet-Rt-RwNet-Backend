# RoyalNet — Production Runbook & Deployment Checklist (Fase 10)

> Dokumen acuan operasional produksi, prosedur backup/restore database murni,
> penanganan insiden darurat, audit secrets, dan checklist deployment production.

---

## 1. Arsitektur Komponen Produksi

```
[Klien / Web Dashboard]
      │ (HTTPS)
[Reverse Proxy: Caddy / Nginx]
      │
[RoyalNet Backend (Node.js Fastify)] ───► [PostgreSQL 16 (Raw SQL 'pg')]
      │ (Transactional Outbox)                     │
      ▼                                            │
 [outbox_events] ◄─────────────────────────────────┘
      │
[Outbox Publisher (Worker)]
      │
 [Redis / BullMQ]
      ├─► [Network Worker] ──(Per-Router Token Bucket)──► [MikroTik CCR2004 Core]
      ├─► [Whatsapp Worker] ──(Per-Device Rate Limit)──► [WA Gateway (Baileys/Wablas)]
      ├─► [Olt Poll/Provision Worker] ──(SNMP / SSH)───► [OLT C-Data / VSOL]
      └─► [Billing & Commission Worker] ───────────────► [PostgreSQL Transaction]
```

---

## 2. Secrets & Konfigurasi Audit

- **Aturan Baku (.clinerules §6):**
  - Tidak ada password router, OLT, atau token yang disimpan mentah di database.
  - Kolom `network_routers.api_password_ref` hanya menyimpan nama environment variable (contoh: `MIKROTIK_CORE_PASSWORD`).
  - Variabel lingkungan hanya didefinisikan di `.env` (yang diabaikan oleh `.gitignore`).
  - Nilai sensitif otomatis disensor oleh `src/core/logger.ts` (`[REDACTED]`) dan `describeEnv()` sebelum ditulis ke log output.

---

## 3. Prosedur Backup & Restore Database (PostgreSQL 16)

### A. Backup Otomatis (Cron Harian 02:00)
```bash
# Dump skema + data terkompresi bzip2/gzip
pg_dump -h 127.0.0.1 -p 5432 -U postgres -F c -b -v -f "/var/backups/royalnet_$(date +%Y%m%d_%H%M%S).dump" royalnet_prod
```

### B. Prosedur Verifikasi Restore (Disaster Recovery Drill)
```bash
# 1. Buat database uji sementara
createdb -h 127.0.0.1 -p 5432 -U postgres royalnet_restore_test

# 2. Restore dari file snapshot
pg_restore -h 127.0.0.1 -p 5432 -U postgres -d royalnet_restore_test -v /var/backups/royalnet_latest.dump

# 3. Jalankan suite smoke test untuk membuktikan integritas skema & fungsi
psql -h 127.0.0.1 -p 5432 -U postgres -d royalnet_restore_test -f db/smoke-test.sql
psql -h 127.0.0.1 -p 5432 -U postgres -d royalnet_restore_test -f db/verify-functions.sql

# 4. Hapus database uji setelah verifikasi lulus
dropdb -h 127.0.0.1 -p 5432 -U postgres royalnet_restore_test
```

---

## 4. Penanganan Insiden & Prosedur Darurat

### A. RouterOS CCR2004 Mengalami Lonjakan CPU (> 70%)
- **Deteksi:** Worker secara otomatis menambahkan penalti jeda tulis 2000 ms bila `network_routers.last_cpu_load_pct > 70`.
- **Aksi Darurat (Kill Switch):**
  - Melalui dashboard menu `MikroTik & Core BNG`, klik tombol **Matikan (Kill)** pada router terkait.
  - Atau melalui API: `PATCH /network/routers/:id/active` dengan `{"isActive": false}`.
  - Saat kill switch aktif, worker melewati semua job mutasi (`reason: 'kill_switch_active'`) sehingga CPU router kembali dingin.

### B. Outbox Events Menumpuk (Dead-Letter / Failed)
- Periksa status via `GET /network/outbox?state=failed`.
- Jika Redis sempat mati dan kembali hidup, publisher secara otomatis me-reclaim baris `processing` yang lease-nya kedaluwarsa.
- Untuk memaksa publish segera: klik **Publish Outbox Sekarang** atau kirim `POST /network/outbox/publish-once`.

---

## 5. Deployment Checklist (Pre-Flight Production)

1. [x] Node.js versi >= 20.11.0 terpasang.
2. [x] PostgreSQL 16 terpasang dengan ekstensi `uuid-ossp` aktif.
3. [x] `db/init.sql` dijalankan 2x terhadap database target (idempotensi 0 error).
4. [x] Seluruh 4 suite verifikasi database lulus (`smoke-test.sql`, `verify-functions.sql`, `smoke-payment-flow.sql`, `verify-service-sql.sql`).
5. [x] TypeScript compiler bersih tanpa error (`npm run typecheck` -> `tsc=0`).
6. [x] Seluruh test suite unit & integration lulus (`npm test`).
7. [x] Kode produksi terkompilasi bersih (`npm run build` -> folder `dist/` terisi).
8. [x] Frontend dashboard terkompilasi bersih (`npm run build` di folder `royalnet`).
9. [x] Variabel rahasia (`DATABASE_URL`, `JWT_SECRET`, password router env) sudah terkonfigurasi di server target dan tidak pernah masuk ke git commit.
