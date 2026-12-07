# ISP FTTH Billing — Backend API

Express + Prisma API. **Setiap menu di sidebar punya endpoint sendiri**, sehingga
tiap menu bisa diuji secara terpisah lewat URL-nya masing-masing.

- Base URL: `http://localhost:5000/api`
- Health check: `GET http://localhost:5000/api/health`

---

## 1. Peta menu → endpoint

| # | Menu sidebar | Halaman FE | Prefix API | Router |
|---|--------------|-----------|-----------|--------|
| 1 | Dashboard | `/dashboard` | `/api/dashboard` | `dashboard.routes.ts` |
| 2 | Pelanggan | `/customers` | `/api/customers` | `customer.routes.ts` |
| 3 | Paket Internet | `/packages` | `/api/packages` | `package.routes.ts` |
| 4 | Tagihan & Pembayaran | `/invoices` | `/api/invoices` | `invoice.routes.ts` |
| 5 | Router MikroTik | `/routers` | `/api/routers` | `router.routes.ts` |
| 6 | Peta Jaringan (Maps) | `/fiber-map` | `/api/fiber-map` | `fiberMap.routes.ts` |
| 7 | Antrean Router | `/jobs` | `/api/jobs` | `job.routes.ts` |
| 8 | Log Aktivitas | `/activity` | `/api/activity` | `activity.routes.ts` |
| 9 | Manajemen Admin | `/admins` | `/api/admins` | `admin.routes.ts` |
| — | Login / sesi | — | `/api/auth` | `auth.routes.ts` |
| — | Data pendukung peta | — | `/api/fiber-routes`, `/api/fiber-odps` | `fiberRoute.routes.ts`, `fiberOdp.routes.ts` |
| — | Portal client | — | `/api/portal` | `portal.routes.ts` |
| — | Webhook Midtrans | — | `/api/payment` | `payment.routes.ts` |

> `routes/index.ts` hanya berfungsi sebagai pintu masuk: meng-`use()` satu router
> per prefix. Tidak ada endpoint gabungan lintas menu.

### Alias lama (deprecated, tetap jalan)

| Alias lama | Endpoint yang benar |
|-----------|--------------------|
| `GET /api/dashboard/jobs` | `GET /api/jobs` |
| `GET /api/dashboard/activity` | `GET /api/activity` |
| `GET /api/dashboard/fiber-map` | `GET /api/fiber-map` |
| `GET/POST /api/auth/admins` | `GET/POST /api/admins` |
| `/api/transactions*` | `/api/invoices*` |

Semua alias mengirim header berikut supaya penggunaannya terdeteksi:

```
Deprecation: true
Link: </api/jobs>; rel="successor-version"
Warning: 299 - "Endpoint ini sudah dipindahkan ke /api/jobs dan akan dihapus."
```

---

## 2. Autentikasi

```
POST /api/auth/login
Content-Type: application/json

{ "email": "admin@isp.local", "password": "admin123" }
```

Response:

```json
{ "success": true, "data": { "token": "<jwt>", "user": { "id": "…", "role": "SUPER_ADMIN" } } }
```

Kirim token pada semua request lain:

```
Authorization: Bearer <jwt>
```

Peran: `SUPER_ADMIN` > `ADMIN` > `TECHNICIAN`.

---

## 3. Daftar endpoint per menu

### 3.1 Dashboard — `/api/dashboard`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | Daftar endpoint yang tersedia (petunjuk, bukan data) |
| GET | `/stats` | Kartu ringkasan (pelanggan aktif, pendapatan bulan ini, dll.) |
| GET | `/network-map` | Topologi jaringan skematik |

### 3.2 Pelanggan — `/api/customers`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | List. Filter: `status`, `packageId`, `search` |
| GET | `/:id` | Detail |
| POST | `/?syncRouter=false` | Tambah pelanggan. `syncRouter` default `true` |
| PUT | `/:id` | Ubah pelanggan |
| DELETE | `/:id?mode=soft\|hard` | `soft` (default) = nonaktifkan bila punya transaksi; `hard` = hapus permanen, **409** bila punya transaksi |
| POST | `/:id/isolate?syncRouter=false` | Isolir pelanggan |
| POST | `/:id/activate?syncRouter=false` | Aktifkan kembali |

`syncRouter=false` membuat perubahan **hanya di database** — tidak membuat job
MikroTik, sehingga menu Pelanggan bisa diuji tanpa mengotori menu Antrean Router.

### 3.3 Paket Internet — `/api/packages`

| Method | Path |
|--------|------|
| GET | `/` |
| GET | `/:id` |
| POST | `/` |
| PUT | `/:id` |
| DELETE | `/:id` |

### 3.4 Tagihan & Pembayaran — `/api/invoices`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | Filter: `status`, `periodMonth`, `periodYear`, `customerId`, `search` |
| GET | `/:id` | Detail |
| POST | `/generate` | Generate tagihan periode tertentu |
| POST | `/generate-auto` | Jalankan auto-billing |
| POST | `/:id/manual-payment` | Pembayaran manual |
| DELETE | `/:id` | Hapus invoice |

### 3.5 Router MikroTik — `/api/routers`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | List router |
| GET | `/:id` | Detail |
| POST | `/` | Tambah router |
| PUT | `/:id` | Ubah router |
| DELETE | `/:id` | Hapus router |
| POST | `/:id/ping` | Tes koneksi ke router |

### 3.6 Peta Jaringan — `/api/fiber-map`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | Titik ODP/client, jalur FO, dan `bounds` untuk `fitBounds` |

Data pendukung: `GET /api/fiber-routes`, `GET /api/fiber-odps`.


### 3.7 Antrean Router — `/api/jobs`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | List job MikroTik |

Query param (semua opsional, divalidasi Zod):

| Param | Nilai | Default |
|-------|-------|---------|
| `status` | `QUEUED` \| `PROCESSING` \| `DONE` \| `FAILED` | semua |
| `jobType` | `CREATE_SECRET` \| `UPDATE_PROFILE` \| `DISCONNECT_SESSION` \| `SET_PROFILE_AND_DISCONNECT` \| `SYNC_PROFILE` \| `DELETE_PROFILE` | semua |
| `customerId` | uuid | — |
| `routerId` | uuid | — |
| `limit` | 1–200 | 50 |
| `page` | ≥ 1 | 1 |

Contoh: `GET /api/jobs?status=QUEUED&limit=20&page=1`

### 3.8 Log Aktivitas — `/api/activity`

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | List log aktivitas admin |

| Param | Keterangan |
|-------|-----------|
| `action` | mis. `LOGIN`, `CREATE_CUSTOMER`, `DELETE_CUSTOMER` |
| `entity` | mis. `Customer`, `AdminUser` |
| `actor` | email admin (contains, case-insensitive) |
| `search` | cari di `action` + `entity` + `actor` |
| `from`, `to` | `YYYY-MM-DD` atau ISO date; `to` inklusif sampai 23:59:59 |
| `limit` | 1–200, default 30 |
| `page` | ≥ 1, default 1 |

Contoh: `GET /api/activity?action=LOGIN&from=2026-01-01&to=2026-12-31`

### 3.9 Manajemen Admin — `/api/admins` (SUPER_ADMIN)

| Method | Path | Keterangan |
|--------|------|-----------|
| GET | `/` | List admin. Filter: `role`, `isActive`, `search`, `limit`, `page` |
| POST | `/` | Tambah admin |

---

## 4. Bentuk response

```json
{ "success": true, "data": { }, "message": "opsional" }
```

Endpoint list (jobs / activity / admins) menambahkan `meta`:

```json
{
  "success": true,
  "data": [ ],
  "meta": { "total": 42, "page": 1, "limit": 20, "pages": 3 }
}
```

---

## 5. Kode status & konvensi error

| Status | Penyebab |
|--------|---------|
| 200 | Sukses |
| 201 | Berhasil dibuat |
| 400 | BadRequest dari controller (mis. "Paket tidak ditemukan") |
| 401 | Token tidak ada / tidak valid |
| 403 | Role tidak mencukupi |
| 404 | Data tidak ditemukan (P2025) |
| 409 | Konflik (P2002 / email sudah terdaftar / hapus hard dengan transaksi) |
| 422 | Validasi Zod gagal (body maupun query) |

Bentuk error:

```json
{ "success": false, "message": "…", "details": [ ] }
```

### Kenapa `GET /api/jobs` di browser menjawab 401?

Itu perilaku yang benar. Semua endpoint menu memakai `requireAdmin()`, yang
membaca header `Authorization: Bearer <token>`. Browser biasa tidak mengirim
header tersebut, jadi permintaan ditolak sebelum sampai ke controller. Ambil
token lewat `POST /api/auth/login`, lalu kirim di header (REST Client, Postman,
atau `api.http`).

Field `stack` pada body error **hanya** muncul bila `NODE_ENV=development`.
Matikan sepenuhnya dengan `EXPOSE_ERROR_STACK=false` di `.env` (berguna saat
mendemokan API ke orang lain, karena stack trace membocorkan path file server).

---

## 6. Cara menguji tiap menu

### a. Lewat VS Code REST Client (paling cepat)

1. Buka `backend/api.http`.
2. Jalankan request **0. LOGIN** sekali — token tersimpan otomatis untuk semua request lain.
3. Klik **Send Request** di blok menu yang ingin diuji.

### b. Lewat skrip verifikasi otomatis

```bash
# backend harus berjalan di :5000
node scripts/verifyMenuApi.mjs
```

Skrip ini menembak kesembilan menu dan memastikan masing-masing merespons sendiri.

### c. Lewat browser (GET saja)

Buka `http://localhost:5000/api/jobs` — akan menjawab `401` tanpa token, yang
justru membuktikan route-nya terdaftar dan terpisah.

Menu **Manajemen Admin** (`/api/admins`) hanya untuk `SUPER_ADMIN`.

---

## 7. Sinkronisasi web → MikroTik (PPP secrets)

Saat pelanggan dibuat di menu **Pelanggan**, backend menjalankan
`CREATE_SECRET` sehingga username PPPoE langsung muncul di
**Winbox → PPP → Secrets**.

```
POST /api/customers
        │
        ├─ simpan pelanggan ke database (selalu berhasil lebih dulu)
        │
        └─ queueRouterJob(CREATE_SECRET)
                 │
                 ├─ Redis hidup  → BullMQ → worker → router  (job DONE)
                 └─ Redis mati   → dijalankan langsung (mode sinkron) → router
```

### Tiga syarat agar secret benar-benar muncul

| # | Syarat | Gejala jika belum terpenuhi |
|---|--------|-----------------------------|
| 1 | Redis berjalan **atau** `MIKROTIK_QUEUE_FALLBACK=sync` | Job berhenti di `QUEUED`, `lastError = "Redis tidak merespons"` |
| 2 | `mikrotikProfileName` di menu **Paket** sudah tersinkron ke router (lihat 4.6) | Job `FAILED`: `PPP profile "X" tidak ada di router` |
| 3 | Router `isActive = true` | Job tidak pernah dibuat (`routerId` null) |

Syarat 2 kini **diperiksa lebih dulu** oleh `executeMikrotikJob` lewat
`listPppProfiles()`, sehingga pesan errornya menyebutkan profile apa saja yang
tersedia — bukan error `input does not match any value of profile` dari RouterOS.
Profile tidak perlu dibuat manual di Winbox lagi: menyimpan paket di menu
**Paket Internet** otomatis membuatnya (lihat 4.6).

### Variabel `.env` terkait

```bash
# sync (default) = jalankan langsung ke router bila Redis mati
# queue           = biarkan QUEUED; reconciler worker memasukkannya ke BullMQ
#                   begitu Redis hidup lagi (lihat bagian 8.3)

# Profile yang dipakai saat pelanggan diisolir (harus ada di router!)
ISOLATION_PROFILE_NAME=Profile_Isolir
```

### Membuat profile yang belum ada

Sejak integrasi otomatis (4.6), profil PPP **tidak perlu dibuat manual**.
Simpan paket di menu **Paket Internet** — profil langsung dibuat di router:

```
Nama  : Home-20M            ← field "Nama Profil MikroTik"
Rate  : 20M/20M             ← field "Limit Kecepatan"
```

Bila router sempat mati/terputus saat menyimpan paket, tekan **Sinkronkan ke
router** pada baris paket tersebut (atau **Sinkronkan Semua** di header menu).

Satu-satunya profile yang **masih manual** adalah profile isolir, karena dipakai
tanpa berpasangan dengan paket:

```
Nama  : Profile_Isolir      ← harus sama dengan ISOLATION_PROFILE_NAME
Rate  : 1M/1M
```

Setelah itu menu **Antrean Router** (`/api/jobs`) dapat dipakai untuk memastikan
setiap job berakhir `DONE` beserta `lastError` bila gagal.

## 4.6 Paket Internet ⇄ PPP Profile (otomatis)

Menu **Paket Internet** dan `/ppp/profile` di router selalu dijaga sinkron. Tidak
ada lagi langkah "ketik nama profil di Winbox lebih dulu" untuk paket biasa.

```
POST/PUT /api/packages
        │
        ├─ validasi: profil dipakai paket lain? limit kecepatan valid?
        ├─ simpan paket ke database (selalu berhasil lebih dulu)
        └─ queuePackageProfileJob(SYNC_PROFILE)
                 ├─ Redis hidup → BullMQ → worker → /ppp/profile add|set
                 └─ Redis mati  → dijalankan langsung (mode sinkron)
```

| Aksi di menu | Efek di router |
|--------------|----------------|
| Tambah paket | `SYNC_PROFILE` → profil dibuat (`/ppp/profile/add`) |
| Edit limit / nama profil | `SYNC_PROFILE` untuk nama baru; nama lama dihapus (`DELETE_PROFILE`) hanya bila dibuat aplikasi ini dan tidak dipakai paket lain |
| Hapus paket (tanpa pelanggan) | `DELETE_PROFILE` — profil hilang dari router |
| Hapus paket (masih ada pelanggan) | Paket hanya dinonaktifkan, profil **tidak** dihapus |
| **Sinkronkan ke router** | Memaksa `SYNC_PROFILE` (memperbaiki paket yang tersimpan saat router mati) |
| **Sinkronkan Semua** | Semua paket aktif dikirim ulang (idempoten, berguna setelah reset router) |

Endpoint:

| Method | Path | Keterangan |
|--------|------|------------|
| GET | `/api/packages/ppp-profiles` | Profil yang ada di router + `sync`/`error` (untuk dropdown) |
| GET | `/api/routers/:id/ppp-profiles` | Sama, untuk satu router tertentu |
| POST | `/api/packages/:id/sync` | `202` + 1 job `SYNC_PROFILE` |
| POST | `/api/packages/sync` | `202` + job untuk semua paket aktif |

Kolom baru di tabel `packages` (dipakai `prisma db push`):

| Kolom | Isi |
|-------|-----|
| `pppProfileOwner` | `"billing"` bila profil dibuat aplikasi ini — hanya profil seperti ini yang boleh dihapus saat paket di-rename/hapus |
| `pppSyncedName` | Nama profil terakhir yang disinkronkan (mendeteksi rename) |
| `pppLocalAddress` | Opsional, mis. `10.10.20.1/24` → `local-address` profil |

Keamanan data yang dijaga:

- Profil yang **sudah ada di Winbox lebih dulu** tetap dipakai dan di-update
  rate-limit-nya, tetapi **tidak pernah dihapus** aplikasi (`pppProfileOwner` null).
- Satu nama profil tidak boleh dipakai dua paket aktif (`409 Conflict`) —
  mencegah dua paket saling menimpa rate-limit.
- `POST /api/routers/:id/ppp-profiles` (dan seluruh `/ppp/profile`) membutuhkan
  user API RouterOS dengan izin `write` pada menu PPP.

> Rate-limit baru berlaku pada **sesi PPPoE berikutnya**. Aplikasi sengaja tidak
> memutus sesi pelanggan saat paket diubah; pelanggan melihat kecepatan baru
> setelah modem melakukan reconnect.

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
lalu me-restart service dan memverifikasi hasilnya (5 langkah):

| Langkah | Yang diperiksa |
|---------|----------------|
| 1 | Memurai terpasang (dilewati bila sudah ada) |
| 2 | `memurai.conf` ditulis ulang dari template dengan password dari `.env` |
| 3 | Service `Memurai` di-restart |
| 4 | `PING` -> `PONG` **dan** `maxmemory-policy` = `noeviction` |
| 5 | `REDIS_PASSWORD` di `.env` sama dengan password di `memurai.conf` |

Langkah 4 dan 5 sengaja tegas: salah satu gagal -> skrip berhenti dengan pesan
penyebabnya. Menjalankannya ulang aman; pakai `-SkipInstall` bila hanya ingin
menulis ulang konfigurasi tanpa menyentuh winget.

> **Kenapa muncul `Warning: Using a password with '-a' ...`?**
> Itu peringatan normal dari `memurai-cli.exe` di stderr, **bukan error**.
> Skrip sudah menyaringnya; semua pemanggilan CLI lewat helper `Invoke-MemuraiCli`
> yang melonggarkan `$ErrorActionPreference` secara lokal dan menilai
> keberhasilan dari `$LASTEXITCODE`. Jika Anda masih melihat
> `NativeCommandError` berisi pesan itu, berarti Anda menjalankan salinan skrip
> lama.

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
npm run deploy:reload       # stop -> prisma generate -> tsc -> start  (paling aman)
npm run pm2:start           # pm2 start ecosystem.config.cjs
npm run pm2:status
npm run pm2:logs
npm run pm2:mem             # urut berdasarkan memori
npm run pm2:restart         # restart saja, TANPA generate
npm run pm2:stop
```

### Alur deploy yang benar (Windows)

`prisma generate` menimpa file engine
`node_modules/.prisma/client/query_engine-windows.dll.node`. Windows mengunci
file `.dll` yang sudah dimuat proses berjalan, sehingga rename-nya gagal:

```
EPERM: operation not permitted, rename
  '...query_engine-windows.dll.node.tmp22248' -> '...query_engine-windows.dll.node'
```

Artinya `prisma generate` **tidak bisa** dijalankan selama `billing-api` /
`billing-worker` hidup. Pilih alur sesuai kebutuhan:

| Situasi | Perintah |
|---------|----------|
| Deploy rutin (schema tidak berubah) | `npm run build` lalu `npm run pm2:restart` |
| `schema.prisma` berubah (perlu generate) | `npm run deploy:reload` |
| Manual, ingin melihat tiap langkah | `npm run pm2:stop` → `npm run deploy:build` → `npm run pm2:start` |

`npm run deploy:build` kini memakai `scripts/prismaGenerateSafe.mjs`, yang
mendeteksi proses pemegang DLL lebih dulu dan menolak dengan pesan jelas
alih-alih menampilkan EPERM mentah:

```
[prisma-generate] query_engine-windows.dll.node sedang dipakai PID 23232 (billing-api), PID 27668 (billing-worker).
                Windows mengunci DLL engine yang sudah dimuat proses berjalan,
                sehingga Prisma tidak bisa menimpanya (EPERM: rename).

Hentikan dulu prosesnya:
    npm run pm2:stop
lalu ulangi:
    npm run deploy:build && npm run pm2:start

Atau pakai satu perintah yang urutannya sudah benar:
    npm run deploy:reload
```

Skrip ini juga membersihkan sisa `query_engine-windows.dll.node.tmp*` yang
tertinggal dari percobaan gagal. `--force` melewati pemeriksaan pemegang
(berguna bila deteksi keliru):

```powershell
npm run prisma:generate:safe -- --force
```

Skrip **tidak** mematikan PM2 sendiri — mematikan API diam-diam akan membuat
web 502 tanpa peringatan.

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

### Mode dev vs PM2: jangan rebutan port 5000

`npm run dev` dan `billing-api` sama-sama memakai `PORT` dari `.env` (5000).
Salah satu **harus** berhenti, atau jalankan dev di port lain:

| Yang ingin dilakukan | Perintah |
|----------------------|----------|
| Development, PM2 dimatikan | `npm run pm2:stop` lalu `npm run dev` |
| Development **selain** PM2 tetap hidup | `npm run dev:alt` (port **5001**) |
| Port dev lain lagi | `npm run dev:alt -- 5002` |
| Production / demo | `npm run pm2:start` (pastikan `npm run dev` sudah mati) |

`npm run dev:alt` (lihat `scripts/devAlt.mjs`) menjalankan `ts-node-dev` dengan
`PORT=5001` **dan** `RUN_INLINE_WORKER=false`, karena `billing-worker` milik PM2
sudah menjadi konsumen antrean. Ingin worker inline juga (mis. tanpa PM2)?
Pakai `$env:DEV_ALT_INLINE_WORKER='true'; npm run dev:alt`.

Jangan menulis `set PORT=5001&& ...` di `package.json`: sintaks itu hanya jalan
di `cmd.exe`, gagal di PowerShell dan Linux/macOS. Skrip Node dipakai supaya
portabel tanpa menambah dependency `cross-env`.

#### `EADDRINUSE`: address already in use :::5000

Sejak `src/server.ts` dibenahi, kegagalan bind **dihentikan lebih dulu**:
worker BullMQ dan cron tidak pernah dibuat, proses keluar dengan kode 1, dan
pesan yang tampil berisi langkah perbaikannya. Dulu cron sempat tercetak
"dijadwalkan" lalu server gagal listen, sehingga log tampak sehat padahal API
mati.

| Gejala | Penyebab | Perbaikan |
|--------|----------|-----------|
| `❌ Port 5000 tidak bisa dipakai (EADDRINUSE)` saat `npm run dev` | PM2 `billing-api` masih jalan | `npm run pm2:stop`, lalu `npm run dev` |
| Pesan sama saat `npm run pm2:start` | `npm run dev` masih jalan | hentikan dev (Ctrl+C), lalu `npm run pm2:start` |
| Tidak yakin siapa pemegangnya | — | `Get-NetTCPConnection -LocalPort 5000 -State Listen \| Select-Object OwningProcess` lalu `Get-Process -Id <PID>` |
| Butuh dua-duanya hidup | — | `npm run dev:alt` (port 5001) |

> Perubahan `.ts` memicu respawn `ts-node-dev`, jadi pesan error bisa berulang
> setiap file disimpan. Selesaikan penyebabnya, jangan hanya menutup terminal.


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
