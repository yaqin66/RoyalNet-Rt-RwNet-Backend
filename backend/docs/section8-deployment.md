## 8. Deployment RAM-rendah: PM2 + Memurai (pengganti Docker)

Target mesin: laptop 16 GB yang dipakai sehari-hari (VS Code, Chrome, PostgreSQL
native). Docker Desktop memakan 1.5-2 GB hanya untuk VM WSL2 sebelum container
apa pun berjalan, jadi Redis dan process manager diganti versi native Windows.

| Komponen | Sebelum | Sesudah | RAM terukur |
|----------|---------|---------|-------------|
| Redis | container Docker | **Memurai** (Windows service) | ~38 MB |
| API + worker | `npm run dev` (ts-node-dev) | **PM2** x2 proses fork | ~100 MB + ~81 MB |
| Total | ~1.5-2 GB | | **~285 MB** |

### 8.1 Memurai (Redis untuk Windows)

```powershell
# WAJIB PowerShell "Run as administrator" (Memurai mendaftarkan Windows Service)
cd backend
powershell -ExecutionPolicy Bypass -File scripts\install-memurai.ps1
```

Skrip tersebut memasang Memurai lewat winget, menulis
`C:\Program Files\Memurai\memurai.conf` dari template `docs/memurai.conf.template`,
lalu me-restart service dan memverifikasi `PING -> PONG`.

Isi konfigurasi yang dipakai:

```conf
bind 127.0.0.1
protected-mode yes
port 6379
requirepass <sama dengan REDIS_PASSWORD di .env>
maxmemory 64mb
maxmemory-policy noeviction
appendonly yes
```

> **`maxmemory-policy noeviction` bukan pilihan.**
> BullMQ menyimpan job di Redis list. Dengan policy `allkeys-lru` (default di
> banyak image Redis) Redis akan **menghapus job yang belum diproses** ketika
> memori penuh — pelanggan tetap tercatat di web tetapi tidak pernah dibuatkan
> PPPoE secret, tanpa error apa pun. `noeviction` membuat Redis menolak write
> dan menampilkan error yang jelas.

Verifikasi manual:

```powershell
& "C:\Program Files\Memurai\memurai-cli.exe" -a <password> ping
# -> PONG  (abaikan warning "Using a password with '-a' ... may not be safe")

& "C:\Program Files\Memurai\memurai-cli.exe" -a <password> ping   # tanpa -a -> NOAUTH
```

### 8.2 PM2

```powershell
npm install -g pm2
cd backend
npm run deploy:build        # prisma generate + tsc  (PM2 menjalankan dist/)
npm run pm2:start           # pm2 start ecosystem.config.cjs
npm run pm2:status
npm run pm2:logs
npm run pm2:mem             # urut berdasarkan memori
npm run pm2:restart
npm run pm2:stop
```

`ecosystem.config.cjs` mendefinisikan dua proses:

| Nama | Script | Peran |
|------|--------|-------|
| `billing-api` | `dist/server.js` | HTTP API, `RUN_INLINE_WORKER=false` |
| `billing-worker` | `dist/jobs/worker-entry.js` | Konsumen BullMQ + reconciler |

**Jangan** memakai `pm2 start -i max` / cluster mode. Alasannya:

1. Mesin ini punya 12 core; cluster mode membuat satu V8 isolate per core
   (~60 MB masing-masing) tanpa manfaat — beban API-nya kecil.
2. Koneksi BullMQ memakai `maxRetriesPerRequest: null`. Menggandakan proses
   konsumen secara membabi buta membuat jumlah worker sulit dilacak, dan job
   yang sama berpotensi dieksekusi dua kali ke router.

`billing-api` sengaja **tidak** menjalankan worker (`RUN_INLINE_WORKER=false`).
Tanpa flag itu kedua proses menjadi konsumen antrean yang sama.

> **Hentikan `npm run dev` sebelum `npm run pm2:start`.**
> Keduanya memakai port 5000 dan `.env` yang sama; yang kalah akan crash-loop.

### 8.3 Pemulihan job yang gagal masuk antrean

`mikrotik_jobs` adalah tabel audit yang ditulis **sebelum** job dikirim ke
BullMQ. Jika Redis sedang mati, baris itu tetap ada dengan `bullJobId = NULL`.
Tanpa penanganan khusus job tersebut tidak akan pernah diproses.

`src/jobs/queues/mikrotikReconciler.ts` berjalan di proses worker dan setiap
`RECONCILE_INTERVAL_MS` (default 60 detik) mengambil job `QUEUED` dengan
`bullJobId = NULL` (maksimal 30 hari) lalu memasukkannya ke BullMQ.

Batasan yang perlu diketahui:

- Job `CREATE_SECRET` **tidak bisa** dipulihkan otomatis, karena password PPPoE
  terenkripsi di tabel pelanggan dan tidak disimpan di `payload`. Reconciler
  menandainya `FAILED` dengan pesan yang jelas; simpan ulang pelanggan atau
  buat secret ulang dari menu Pelanggan.
- Job yang retry-nya belum habis tetap memegang `bullJobId`, sehingga reconciler
  tidak membuat salinan kedua yang berjalan paralel. `bullJobId` baru
  dilepas saat percobaan terakhir gagal (status menjadi `FAILED`).

### 8.4 Mengubah mode fallback

```bash
# Setelah Memurai berjalan, pakai antrean sungguhan:
MIKROTIK_QUEUE_FALLBACK=queue

# Bila ingin tetap jalan tanpa Redis (job dieksekusi di dalam request HTTP):
MIKROTIK_QUEUE_FALLBACK=sync
```

Dengan `sync`, ketika Redis mati request ditahan sampai `ENQUEUE_TIMEOUT_MS`
(2 detik) lalu job dijalankan langsung. Tetap perlu menyalakan Memurai agar
menu **Antrean Router** menampilkan job dengan `bullJobId` yang valid.

### 8.5 Hasil uji

| Uji | Hasil |
|-----|-------|
| `POST /api/customers` saat Memurai hidup | 28 ms, job `DONE`, `bullJobId=14`, secret muncul dengan profile `Home-20M` |
| `POST /api/customers` saat Memurai mati | 2018 ms, job `QUEUED`, `lastError` jelas, API tidak hang |
| Memurai dinyalakan kembali | Worker memproses job tertunda menjadi `DONE` |
| `GET /api/customers` saat Memurai mati | 7 ms (tidak terpengaruh) |
| `node scripts/verifyMenuApi.mjs` | 41/41 checks passed |
| `npm run build` (backend) | tsc exit 0 |
| `tsc -b` + `vite build` (frontend) | exit 0 |

### 8.6 Membersihkan data uji

```powershell
node dist\scripts\cleanupTestData.js
```

Menghapus pelanggan uji (`uji-*`) beserta PPPoE secret dan baris audit
`mikrotik_jobs` miliknya.
