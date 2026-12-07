# Sistem Billing Internet (ISP FTTH)

Sistem billing web **production-ready** untuk penyedia layanan internet (ISP) **Fiber-to-the-Home (FTTH)**.
Menggunakan autentikasi **PPPoE melalui router MikroTik** dan terintegrasi penuh dengan **Midtrans Payment Gateway**.

---

## ✨ Fitur Utama

| Modul | Deskripsi |
| --- | --- |
| **Dashboard Admin** | Kartu ikhtisar (pelanggan aktif/terisolir, pendapatan bulan ini), grafik tren 6 bulan, pembayaran terbaru |
| **Manajemen Pelanggan** | CRUD lengkap + provisioning akun PPPoE otomatis ke MikroTik |
| **Manajemen Paket** | Paket internet dengan pemetaan `mikrotikProfileName` |
| **Manajemen Router** | Multi-router MikroTik, kredensial API terenkripsi AES-256-GCM, tes konektivitas |
| **Tagihan & Pembayaran** | Generate tagihan bulanan (`INV/YYYYMM/XXXX`), pembayaran manual, integrasi Midtrans |
| **Isolir Otomatis** | Cron harian 00:01 mendeteksi pelanggan menunggak & mengisolir di router |
| **Antrean Router (BullMQ)** | Retry *exponential backoff* 5x (mulai 5 menit) saat router offline/restart |
| **Portal Pelanggan** | Login mobile-friendly, cek tagihan, bayar online via Midtrans Snap popup |
| **Log Aktivitas** | Jejak audit seluruh aksi admin & sistem |

---

## 🧱 Stack Teknologi

**Backend**
- Node.js + **Express.js** (TypeScript)
- **Prisma ORM** + PostgreSQL
- **Zod** untuk validasi input
- **BullMQ** + **Redis** untuk antrean & retry job router
- **node-cron** untuk penjadwalan isolir otomatis
- **routeros-client** untuk interaksi MikroTik RouterOS API
- **midtrans-client** untuk pembuatan Snap Token
- `express-async-handler` + global error handler (server tidak crash saat promise error)

**Frontend**
- **React 18** + **Vite** + **TypeScript**
- **Tailwind CSS v3**
- **Zustand** untuk state global
- **React Router v6** (menu sidebar dinamis)
- **react-hook-form** untuk form
- **axios**, **recharts**, **clsx**

---

## 📁 Struktur Proyek

```
system_billing/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma          # Skema database (7 model)
│   │   └── seed.ts                # Data awal (admin, paket, router, pelanggan)
│   ├── src/
│   │   ├── config/                # env, prisma, redis, midtrans
│   │   ├── controllers/           # auth, customer, package, router, transaction, dashboard, portal, webhook
│   │   ├── jobs/
│   │   │   ├── cron/isolateOverdue.ts      # Cron isolir otomatis
│   │   │   ├── queues/mikrotik.queue.ts    # Definisi BullMQ Queue
│   │   │   ├── workers/mikrotik.worker.ts  # Worker interaksi router
│   │   │   └── worker-entry.ts             # Entry point worker standalone
│   │   ├── middlewares/           # auth, validate, errorHandler
│   │   ├── routes/                # Definisi endpoint REST
│   │   ├── services/              # mikrotik.service, payment.service
│   │   ├── utils/                 # crypto, jwt, password, invoiceNumber, dll
│   │   ├── validators/            # Skema Zod
│   │   ├── app.ts                 # Konfigurasi Express
│   │   └── server.ts              # Entry point server
│   ├── .env.example
│   └── package.json
│
└── frontend/
    ├── src/
    │   ├── components/            # UI reusable (Badge, Button, Modal, dll)
    │   ├── config/menuConfig.ts   # Konfigurasi menu sidebar dinamis
    │   ├── layouts/               # AdminLayout
    │   ├── pages/                 # Halaman dashboard admin
    │   │   └── portal/            # Portal pelanggan (mobile responsive)
    │   ├── routes/                # ProtectedRoute (admin & client)
    │   ├── services/              # api, endpoints, portalApi
    │   ├── stores/                # Zustand: auth, portal, toast
    │   ├── types/                 # TypeScript types
    │   └── utils/                 # format currency, date, dll
    ├── tailwind.config.js
    └── package.json
```

---

## 🚀 Cara Menjalankan

### Prasyarat
1. **Node.js** ≥ 18 → https://nodejs.org
2. **PostgreSQL** ≥ 14 (lokal atau Docker)
3. **Redis** ≥ 6 (wajib untuk BullMQ)
4. (Opsional) Router **MikroTik** dengan API enabled (`/ip service enable api`)
5. (Opsional) Akun **Midtrans Sandbox** → https://dashboard.sandbox.midtrans.com

---

### 1. Backend

```bash
cd backend
npm install

# Salin konfigurasi lingkungan
copy .env.example .env      # Windows
# cp .env.example .env      # Linux / macOS
```

Edit `backend/.env`, minimal sesuaikan:

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/isp_billing?schema=public"
REDIS_HOST=127.0.0.1
JWT_SECRET=<string-random-panjang>
MIKROTIK_ENCRYPTION_KEY=<64-karakter-hex>
MIDTRANS_SERVER_KEY=<server-key-midtrans>
MIDTRANS_CLIENT_KEY=<client-key-midtrans>
```

Generate encryption key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Siapkan database & jalankan migrasi + seed:

```bash
npx prisma generate
npx prisma migrate dev --name init   # atau: npx prisma db push
npm run seed
```

Jalankan server:

```bash
npm run dev
```

API tersedia di `http://localhost:5000` — cek `http://localhost:5000/api/health`.

> Server menjalankan **worker BullMQ inline** secara default agar deployment single-node
> langsung berfungsi. Untuk production dengan beban tinggi jalankan worker terpisah:
>
> ```bash
> # Terminal 1
> set RUN_INLINE_WORKER=false && npm run dev
> # Terminal 2 (setelah build)
> npm run build && npm run worker
> ```

---

### 2. Frontend

```bash
cd frontend
npm install

copy .env.example .env      # Windows
# cp .env.example .env      # Linux / macOS
```

Isi `VITE_MIDTRANS_CLIENT_KEY` dengan **client key** Midtrans yang sama dengan backend
(biarkan `VITE_API_URL` kosong agar memakai proxy Vite ke `localhost:5000`).

```bash
npm run dev
```

Buka:
- **Dashboard Admin** → http://localhost:5173/login
- **Portal Pelanggan** → http://localhost:5173/portal/login

---

## 🏗️ Build & Verifikasi (Production)

Seluruh proyek sudah **terverifikasi berhasil di-build** (backend `tsc` clean, frontend `vite build` 747 modul, Prisma schema valid).

### Backend

```bash
cd backend
npx prisma validate        # memastikan schema.prisma valid
npm run build              # tsc -p tsconfig.json  -> dist/
npm start                  # node dist/server.js
```

### Frontend

```bash
cd frontend
npm run build              # tsc -b && vite build  -> dist/
npm run preview            # serve hasil build
```

### Audit cepat

```bash
# Type-check tanpa emit (backend & frontend)
npx tsc -p tsconfig.json --noEmit
```

### Catatan pemasangan dependensi (npm 11+)

npm 11 memblokir *install script* secara default. Agar **Prisma Client** ter-generate
dengan benar, setujui script berikut setelah `npm install`:

```bash
cd backend
npm install-scripts approve @prisma/client prisma @prisma/engines msgpackr-extract
npx prisma generate
```

Untuk frontend, setujui `esbuild`:

```bash
cd frontend
npm install-scripts approve esbuild
```

---

## 🧪 Verifikasi Sudah Dilakukan

| Tahap | Perintah | Hasil |
| --- | --- | --- |
| Generate Prisma Client | `npx prisma generate` | ✔ Client v5.22.0 ter-generate |
| Validasi schema | `npx prisma validate` | ✔ Schema valid |
| Type-check backend | `tsc -p tsconfig.json --noEmit` | ✔ 0 error |
| Build backend | `npm run build` | ✔ `dist/` terbentuk |
| Type-check frontend | `tsc -p tsconfig.json --noEmit` | ✔ 0 error |
| Build frontend | `npm run build` | ✔ 747 modul, `dist/` terbentuk |
| Runtime smoke test | `node smoke_test.js` | ✔ Semua modul ter-load, Express app terbangun |

> Skrip bantu di root repo: `install.bat` (install backend+frontend), `build_all.bat`
> (build keduanya), `typecheck_backend.bat` / `typecheck_frontend.bat` (type-check),
> `setup_env.js` (generate `.env` backend dengan kunci acak), dan `smoke_test.js`
> (verifikasi runtime modul terkompilasi tanpa perlu DB/Redis hidup).

---

## 🔑 Akun Default (hasil seed)

| Peran | URL | Kredensial |
| --- | --- | --- |
| Super Admin | `/login` | `admin@isp.local` / `admin123` |
| Pelanggan contoh | `/portal/login` | PPPoE: `budi.home`, Telepon: `081234567890` |

> **Catatan autentikasi portal:** username = `pppoeUsername`, password = `phoneNumber` terdaftar.

---

## 🔌 Endpoint API Utama

| Method | Endpoint | Akses | Keterangan |
| --- | --- | --- | --- |
| `POST` | `/api/auth/login` | publik | Login admin (JWT) |
| `GET` | `/api/auth/me` | admin | Profil admin aktif |
| `POST` | `/api/auth/admins` | SUPER_ADMIN | Tambah admin |
| `GET` | `/api/dashboard/stats` | admin | Statistik dashboard |
| `GET/POST/PUT/DELETE` | `/api/packages` | admin | CRUD paket |
| `GET/POST/PUT/DELETE` | `/api/routers` | admin | CRUD router (+ `/:id/ping`) |
| `GET/POST/PUT/DELETE` | `/api/customers` | admin | CRUD pelanggan |
| `POST` | `/api/customers/:id/isolate` | admin | Isolir manual |
| `POST` | `/api/customers/:id/activate` | admin | Aktivasi manual |
| `GET` | `/api/transactions` | admin | Daftar tagihan |
| `POST` | `/api/transactions/generate` | admin | Generate tagihan bulanan |
| `POST` | `/api/transactions/:id/manual-payment` | admin | Catat pembayaran manual |
| `GET` | `/api/portal/summary` | pelanggan | Ringkasan portal |
| `GET` | `/api/portal/invoices` | pelanggan | Riwayat tagihan |
| `POST` | `/api/portal/pay` | pelanggan | Buat Snap Token pembayaran |
| `POST` | `/api/payment/callback` | Midtrans | **Webhook** notifikasi pembayaran |

---

## 🔐 Keamanan

1. **Password router & PPPoE** disimpan terenkripsi **AES-256-GCM** (`MIKROTIK_ENCRYPTION_KEY`).
2. **Password admin** di-hash dengan **bcrypt** (10 salt rounds).
3. **JWT** terpisah untuk admin (`type: admin`) & pelanggan (`type: client`).
4. **Webhook Midtrans** diverifikasi dengan **HMAC SHA-512**:
   `sha512(order_id + status_code + gross_amount + serverKey)`.
   Signature tidak valid → **HTTP 403**, transaksi tidak diubah.
5. **Helmet** + **CORS whitelist** + limitasi body 2 MB.

---

## ⚙️ Alur Bisnis Kunci

### Isolir Otomatis (Cron 00:01)
`src/jobs/cron/isolateOverdue.ts`
1. Cari pelanggan `status = ACTIVE` dengan `dueDate <= tanggal hari ini`.
2. Cek adanya transaksi `PENDING` pada bulan berjalan.
3. Ubah status pelanggan → `ISOLATED` (langsung di database).
4. Kirim job `SET_PROFILE_AND_DISCONNECT` ke BullMQ → profil PPP diubah ke
   `Profile_Isolir` dan sesi aktif diputus agar ONT pelanggan segera re-connect.

### Webhook Pembayaran Midtrans
`src/controllers/webhook.controller.ts`
1. Verifikasi signature (403 bila gagal).
2. Bila `settlement`/`capture`:
   - Transaksi → `SUCCESS` + `paidAt = now()`
   - Pelanggan → `ACTIVE`
   - Job reaktivasi dikirim ke BullMQ (**tidak menunggu** komunikasi router).
3. Selalu membalas **HTTP 200 OK** dengan cepat agar Midtrans tidak timeout.

### Ketahanan (Resilience)
- Semua handler dibungkus `express-async-handler` → error tertangkap global handler.
- BullMQ retry **exponential backoff**: 5x percobaan, mulai 5 → 10 → 20 → 40 menit.
  Pelanggan yang **sudah membayar** tidak akan tetap terisolir hanya karena router sedang restart.
- Status setiap pekerjaan tercatat di tabel `mikrotik_jobs` dan dapat dipantau di menu
  **Antrean Router** pada dashboard.

---

## 🧪 Menghubungkan Midtrans

1. Daftar di https://dashboard.sandbox.midtrans.com dan ambil **Server Key** & **Client Key**.
2. Isi kedua key tersebut di `backend/.env` dan `VITE_MIDTRANS_CLIENT_KEY` di `frontend/.env`.
3. Ekspos backend Anda ke internet (mis. `ngrok http 5000`).
4. Set **Payment Notification URL** di Midtrans Dashboard ke:
   `https://<domain-anda>/api/payment/callback`

---

## 📜 Skrip NPM

**Backend**

| Skrip | Fungsi |
| --- | --- |
| `npm run dev` | Jalankan server (hot reload) |
| `npm run build` | Kompilasi TypeScript ke `dist/` |
| `npm start` | Jalankan build produksi |
| `npm run worker` | Jalankan worker MikroTik standalone |
| `npm run prisma:migrate` | Buat & jalankan migrasi |
| `npm run prisma:push` | Sinkronisasi skema tanpa migrasi |
| `npm run seed` | Isi data awal |
| `npm run studio` | Buka Prisma Studio |

**Frontend**

| Skrip | Fungsi |
| --- | --- |
| `npm run dev` | Dev server Vite |
| `npm run build` | Build produksi |
| `npm run preview` | Preview hasil build |

---

## 📝 Catatan

- Pastikan nama **PPP Profile** di router MikroTik sama persis dengan kolom
  `mikrotikProfileName` pada Paket, serta buat profil **`Profile_Isolir`**
  (dapat diubah via `ISOLATION_PROFILE_NAME`).
- Aktifkan API RouterOS: **IP → Services → api** (port default `8728`), lalu buat
  user khusus API dengan hak akses minimum `read`, `write`, `policy`.
- Nomor invoice mengikuti format wajib **`INV/YYYYMM/XXXX`** dengan urutan per bulan.
