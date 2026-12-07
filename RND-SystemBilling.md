AWAL SPESIFIKASI TEKNIS UNTUK AI AGENT

# TINJAUAN SISTEM & STACK TEKNOLOGI

Anda adalah seorang pengembang full-stack ahli. Tugas Anda adalah membangun Sistem Billing Web siap produksi (production-ready) untuk penyedia layanan internet (ISP) Fiber-to-the-Home (FTTH). Sistem ini menggunakan autentikasi PPPoE melalui router MikroTik dan terintegrasi penuh dengan Midtrans Payment Gateway.

*   **Frontend:** React.js dengan Vite (Build tool super cepat), TypeScript (Pengetikan statis ketat), Tailwind CSS (Desain UI), Zustand (Manajemen State Global), React Router v6.
*   **Backend:** Node.js dengan Express.js (Framework server), Prisma ORM (Interaksi database yang aman dan terstruktur), Zod (Validasi input data).
*   **Database:** PostgreSQL (Database relasional untuk menjaga integritas data dan relasi antar tabel).
*   **Antrean & Background Jobs:** Redis + BullMQ (Sangat krusial untuk mekanisme antrean tugas dan coba-ulang/retry saat router MikroTik sedang offline).
*   **Dependensi MikroTik:** `routeros-client` (Pustaka Node.js yang paling stabil untuk interaksi dengan API RouterOS).

---

## 1. SKEMA DATABASE (PRISMA ORM)

Buat file `schema.prisma` untuk entitas berikut dengan relasi yang ketat dan menggunakan UUID (Universal Unique Identifier):

### A. Tabel `MikrotikRouter`
*   `id` (String, @id, @default(uuid()))
*   `name` (String) - Nama identitas router (misal: "Core Router Area A")
*   `ipAddress` (String) - Alamat IP router
*   `apiUsername` (String)
*   `apiPassword` (String) - **WAJIB** dienkripsi sebelum disimpan ke database.
*   `apiPort` (Int, @default(8728))
*   `createdAt` & `updatedAt`

### B. Tabel `Package` (Paket Internet)
*   `id` (String, @id, @default(uuid()))
*   `name` (String) - Nama paket (misal: "Paket Home 20 Mbps")
*   `mikrotikProfileName` (String) - **PENTING:** Nama ini harus sama persis dengan nama *Profile* di MikroTik.
*   `price` (Decimal) - Harga langganan bulanan
*   `speedLimit` (String) - Batas kecepatan (misal: "20M/20M")
*   `customers` (Relasi Has-Many ke model Customer)
*   `createdAt` & `updatedAt`

### C. Tabel `Customer` (Data Pelanggan)
*   `id` (String, @id, @default(uuid()))
*   `packageId` (String) - Relasi ke model Package
*   `name` (String) - Nama lengkap pelanggan
*   `phoneNumber` (String) - Nomor telepon / WhatsApp
*   `address` (String) - Alamat pemasangan
*   `odpName` (String) - Titik ODP (misal: "ODP-ANGGREK-04")
*   `odpPort` (Int) - Nomor port pada ODP
*   `opticalPower` (String) - Redaman kabel (misal: "-19 dBm")
*   `pppoeUsername` (String, @unique) - Username PPPoE untuk modem
*   `pppoePassword` (String) - Password PPPoE
*   `status` (Enum: ACTIVE, ISOLATED, INACTIVE, @default(ACTIVE)) - Status koneksi
*   `dueDate` (Int, @default(10)) - Tanggal jatuh tempo tagihan setiap bulannya
*   `transactions` (Relasi Has-Many ke model Transaction)
*   `createdAt` & `updatedAt`

### D. Tabel `Transaction` (Data Tagihan & Pembayaran)
*   `id` (String, @id, @default(uuid()))
*   `customerId` (String) - Relasi ke model Customer
*   `invoiceNumber` (String, @unique) - Format wajib: INV/YYYYMM/XXXX
*   `amount` (Decimal) - Jumlah tagihan
*   `paymentStatus` (Enum: PENDING, SUCCESS, EXPIRED, FAILED, @default(PENDING))
*   `paymentMethod` (String?) - Opsional, diisi saat pembayaran berhasil
*   `midtransSnapToken` (String?) - Disimpan untuk memanggil popup Midtrans UI
*   `paidAt` (DateTime?) - Waktu pembayaran berhasil
*   `createdAt` & `updatedAt`

---

## 2. LAYANAN INTI & LOGIKA BISNIS (BACKEND)

Implementasikan layanan (*services*) berikut dalam TypeScript:

### A. Layanan Interaksi MikroTik (`src/services/mikrotik.service.ts`)
Buat class/fungsi menggunakan `routeros-client` untuk berinteraksi dengan RouterOS API:
1.  `connectRouter(routerId)`: Membuka koneksi menggunakan kredensial IP, username, dan password (setelah didekripsi) dari database.
2.  `createPppoeSecret(username, password, profile)`: Mengeksekusi perintah MikroTik `/ppp/secret/add`.
3.  `updatePppoeProfile(username, newProfile)`: Mengeksekusi perintah `/ppp/secret/set` (Digunakan untuk mengisolir atau mengaktifkan kembali pelanggan).
4.  `disconnectActiveSession(username)`: Mengeksekusi `/ppp/active/print` untuk mencari user yang sedang online, lalu jalankan `/ppp/active/remove` pada ID tersebut. **(Ini wajib dilakukan agar modem ONT pelanggan langsung me-refresh koneksinya dan mendapatkan profil kecepatan/isolir yang baru).**

### B. Sistem Isolir Otomatis (Cron Job)
Buat penjadwalan tugas menggunakan `node-cron` (`src/jobs/cron/isolateOverdue.ts`):
*   **Jadwal:** Berjalan setiap hari pada pukul 00:01 AM (`1 0 * * *`).
*   **Logika Aturan:**
    1.  Cari data pelanggan di Prisma di mana `status === 'ACTIVE'`.
    2.  Cek apakah tanggal hari ini >= `dueDate` (jatuh tempo).
    3.  Cek apakah mereka memiliki transaksi dengan status `PENDING` pada bulan berjalan.
    4.  **Jika Terlambat (Overdue):**
        *   Ubah status di database pelanggan menjadi `ISOLATED`.
        *   Kirim pekerjaan (Job) ke antrean **BullMQ** (`MikrotikQueue`) untuk mengubah profil PPPoE di router menjadi 'Profile_Isolir' dan segera memutus sesi aktif (*disconnect active session*).

---

## 3. INTEGRASI PAYMENT GATEWAY MIDTRANS

### A. Inisiasi Pembayaran Tagihan
Ketika pelanggan mengklik "Bayar Sekarang" di Portal Klien:
*   Gunakan SDK Node.js `midtrans-client` untuk membuat request Snap Token.
*   Parameter wajb: `transaction_details.order_id` (Nomor Invoice), `transaction_details.gross_amount` (Harga Paket), `customer_details` (Nama, No Telepon).
*   Simpan `snapToken` yang dihasilkan ke dalam tabel `Transaction` di database, lalu kembalikan token tersebut ke frontend agar UI Midtrans Snap dapat muncul.

### B. Webhook Controller (`src/controllers/webhook.controller.ts`)
Buat endpoint POST `/api/payment/callback` untuk menerima notifikasi otomatis (server-to-server) dari sistem Midtrans.
**Syarat Logika Sangat Ketat:**
1.  **Verifikasi Keamanan (Signature):** Hitung HMAC SHA512 menggunakan modul `crypto` bawaan Node.js: `crypto.createHash('sha512').update(order_id + status_code + gross_amount + serverKey).digest('hex')`. Jika hasilnya berbeda dengan `signature_key` dari Midtrans, tolak request tersebut (Return 403).
2.  **Validasi Status:** Jika `transaction_status` adalah 'settlement' atau 'capture':
    *   Ubah `paymentStatus` menjadi `SUCCESS` dan set `paidAt` = `new Date()`.
    *   Ubah status pelanggan menjadi `ACTIVE`.
    *   **Pemicu Reaktivasi Router:** Kirim pekerjaan baru ke **BullMQ** (`ActivateInternetWorker`) yang berisi instruksi untuk mengubah kembali pelanggan ke profil paket aslinya dan memutus sesi yang terisolir.
3.  **Respon Instan:** Endpoint ini WAJIB mengembalikan HTTP 200 OK dengan sangat cepat (langsung setelah data di-save dan BullMQ di-trigger). Jangan pernah menunggu proses komunikasi API MikroTik selesai di dalam controller ini agar tidak terjadi *Timeout* dari sisi Midtrans.

---

## 4. UI/UX & ANTARMUKA PENGGUNA (REACT FRONTEND)

### A. Admin Dashboard
*   **Kartu Ikhtisar (Overview):** Menampilkan jumlah Pelanggan Aktif, Pelanggan Terisolir, dan Total Pendapatan bulan ini.
*   **Manajemen Pelanggan:** Formulir CRUD menggunakan `react-hook-form` dan divalidasi oleh `zod`. Ketika admin menekan tombol "Simpan", backend akan langsung membuatkan akun PPPoE (`createPppoeSecret`) di MikroTik.
*   **Sistem Menu Dinamis (Dynamic Routing):** Buat konfigurasi Sidebar Menu berbasis Array/JSON (contoh: `menuConfig.ts`). Jangan melakukan *hardcode* menu HTML di komponen Sidebar, agar jika ada penambahan fitur (misal modul tiket bantuan), pengembang hanya perlu menambah list di file config.

### B. Portal Klien (Akses Pelanggan - Wajib Responsif di HP)
*   **Sistem Login:** Autentikasi yang mudah. Username menggunakan `pppoeUsername` dan Password menggunakan `phoneNumber`. Simpan Token JWT yang diterima dari backend ke dalam `Zustand` atau `localStorage`.
*   **Tampilan Tagihan:** Desain kartu yang bersih. Menampilkan nominal tagihan, periode bulan, dan status jelas (LUNAS / BELUM DIBAYAR).
*   **Pemicu Pembayaran (Payment Trigger):** Sebuah tombol "Bayar" yang memanggil fungsi bawaan Midtrans `window.snap.pay(snapToken)` sehingga opsi QRIS / Virtual Account muncul dalam bentuk pop-up tanpa pindah halaman.

---

## 5. PENANGANAN EROR & KETAHANAN SISTEM (RESILIENCE)

*   Gunakan fungsi pembungkus (middleware `express-async-handler`) di Express.js agar jika terjadi *error* pada promise, server tidak *crash/down* dan otomatis tertangkap oleh *Error Handler Global*.
*   **Mekanisme Coba-Ulang (Retry) BullMQ:** Interaksi API MikroTik saat webhook Midtrans berhasil **WAJIB** ditangani oleh *worker* BullMQ (`src/jobs/workers/mikrotik.worker.ts`). Apabila router MikroTik sedang offline (RTO / Connection Refused / Listrik Mati), sistem tidak boleh menyerah. BullMQ harus dikonfigurasi untuk melakukan *Exponential Backoff Retry* (Contoh: coba lagi maksimal 5 kali, dengan jeda mulai dari 5 menit, 10 menit, dst). Ini mencegah insiden di mana pelanggan sudah membayar tapi internetnya masih terisolir hanya karena router sedang *restart*.

AKHIR DARI SPESIFIKASI TEKNIS UNTUK AI AGENT