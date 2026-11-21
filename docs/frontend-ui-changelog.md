# RoyalNet — Catatan Perubahan UI (Frontend Dashboard)

> **Berkas kunci untuk setiap pembaruan tampilan berikutnya.**
> Setiap perubahan visual di folder `royalnet/` WAJIB dicatat di sini pada commit yang sama.
> Backend (`src/`, `db/`) tidak disentuh oleh catatan ini — lihat `.clinerules` §11.

---

## 1. Prinsip Desain yang Berlaku (WAJIB DIPATUHI)

| Aspek | Aturan |
|---|---|
| **Mode default** | **Light / cerah** (`ThemeContext` default `'light'`). Dark mode tetap tersedia via toggle di `Navbar` / `LoginPage` / `PortalPage`. |
| **Palet** | **Soft Merah–Biru–Hitam**: `brand` (biru lembut `#4f6ef7`), `accent` (merah lembut `#e8616f`), `ink` (charcoal `#1e2430`). Status sukses `emerald`, peringatan `amber`. |
| **Token warna** | Didefinisikan di `index.css` `@theme`: `--color-brand-*`, `--color-accent-*`, `--color-ink-*`, `--color-surface-*`. **Gunakan token ini**, bukan `slate`/`indigo`/`rose` mentah. |
| **Pola kelas** | `bg-white dark:bg-surface-dark-alt` + `border border-ink-200 dark:border-ink-700` + `shadow-sm`. **DILARANG** `bg-slate-800/900/950` tanpa prefix `dark:`. |
| **Teks** | Judul: `text-ink-800 dark:text-white`. Sekunder: `text-ink-500 dark:text-ink-400`. Nominal uang selalu `font-mono`. |
| **Input / Select** | Gunakan `.field` (sudah termasuk `focus:ring-brand-500`). |
| **Tabel** | Gunakan `.data-table` (thead/tbody/hover sudah terdefinisi). |
| **Modal** | Overlay `bg-slate-900/50 backdrop-blur-sm`, panel `bg-white dark:bg-ink-900 border border-ink-200 dark:border-ink-700 shadow-2xl`. |
| **Badge status** | Gunakan `.badge-neutral`, `.badge-brand`, `.badge-danger`, `.badge-success`, `.badge-warning`. **Jangan** tulis `bg-*-500/10 text-*-400` manual. |
| **Tab** | Aktif: `.tab-active`. Idle: `.tab-idle`. Counter: `.counter-pill`. |
| **Tombol** | Primer `.btn-primary`, sekunder `.btn-secondary`, netral `.btn-ghost`, destruktif `.btn-danger`. |
| **Kelas dinamis** | **HATI-HATI**: kelas di dalam ternary (`? 'a' : 'b'`) tidak boleh diproses regex massal — bisa merusak sintaks. Edit manual per blok. |
| **Komentar kode** | **Tidak ada komentar** di file frontend. Penjelasan desain ditaruh di dokumen ini. |
| **Logika bisnis** | **DILARANG** di frontend. Semua angka berasal dari API (`.clinerules` §11.1). |

---

## 2. Struktur File yang Terdampak

```
royalnet/src/
├── index.css                     # token tema, scrollbar, kelas komponen (.surface/.field/.data-table)
├── context/ThemeContext.tsx      # default tema = light, persist ke localStorage (royalnet_theme)
├── components/
│   ├── Navbar.tsx                # header sticky, toggle tema, tombol Portal Pelanggan
│   ├── Sidebar.tsx               # menu grup (PPP, Pelanggan, Billing, Infrastruktur)
│   └── DashboardLayout.tsx       # shell layout + router menu internal
└── pages/
    ├── LoginPage.tsx             # login staf (gradien cerah)
    ├── DashboardHome.tsx         # ringkasan metrik, grafik pendapatan & traffic
    ├── CustomersPage.tsx         # tabel pelanggan + modal tambah (PPPoE)
    ├── PlansPage.tsx             # kartu paket bandwidth + modal CRUD
    ├── InvoicesPage.tsx          # tabel tagihan + filter status
    ├── PaymentsPage.tsx          # riwayat pembayaran + form kasir manual
    ├── NetworkPage.tsx           # router MikroTik, outbox, action jobs
    ├── PppoePage.tsx             # sesi aktif, secrets, traffic monitor
    ├── SuspensionsPage.tsx       # daftar isolir
    ├── SpeedBoostPage.tsx        # riwayat speed boost
    ├── OltPage.tsx               # OLT & redaman optik
    ├── TicketsPage.tsx           # tiket gangguan + lead registrasi
    ├── InventoryPage.tsx         # stok perangkat
    ├── AgentsPage.tsx            # mitra agen & komisi
    └── PortalPage.tsx            # portal pelanggan (login kode pelanggan)
```

---

## 3. Riwayat Perubahan

### 2026-11-15 (revisi 2) — Perbaikan Bug Kontras & Palet Soft Merah–Biru–Hitam

**Masalah yang dilaporkan (dari screenshot):**
1. Badge STATE/STATUS di tabel Outbox & Network Jobs tampil sebagai **kotak hitam kosong** (`bg-slate-800` tanpa `text-*`).
2. Tombol **Probe** hitam tanpa teks terbaca.
3. Tombol **Matikan (Kill)** teks `rose-300` nyaris tak terbaca di latar putih.
4. Dropdown **Pilih Router** di PPPoE berlatar navy pekat, teks tidak terbaca.
5. **Counter tab** PPPoE (angka `0`) berupa lingkaran hitam tanpa teks.
6. Tab aktif `text-indigo-400` terlalu pucat; hover tab `hover:text-slate-200` **tak terlihat** di latar putih.
7. Tab Tickets aktif `text-white` **tak terlihat** di latar putih.
8. Aksen angka ringkasan `text-*-400` terlalu pucat di latar putih.

**Akar masalah:** transformasi massal sebelumnya menghapus kelas light-base dari kelas yang berada di dalam **ternary/template literal**, sehingga pasangan `dark:` menjadi yatim.

**Perbaikan:**

1. **`royalnet/src/index.css`** — palet baru & kelas komponen:
   - `@theme`: `--color-brand-*` (biru lembut `#4f6ef7`), `--color-accent-*` (merah lembut `#e8616f`), `--color-ink-*` (charcoal `#1e2430`), `--color-surface-*`.
   - `body`: `bg-ink-50 text-ink-800` / dark `bg-ink-900 text-ink-100`.
   - Kelas baru: `.btn-ghost`, `.btn-danger`, `.badge-neutral`, `.badge-brand`, `.badge-danger`, `.badge-success`, `.badge-warning`, `.tab-active`, `.tab-idle`, `.counter-pill`.
   - `.field`, `.btn-primary`, `.data-table`, `.surface` dimigrasi ke token `brand`/`ink`.

2. **`NetworkPage.tsx`** — badge state/status memakai `.badge-*` sesuai nilai; tombol Probe → `.btn-ghost`; tombol Kill → pasangan `accent-*`/`emerald-*` dengan `dark:`; angka ringkasan `text-*-600 dark:text-*-400`; kartu router `bg-ink-50 dark:bg-ink-900`; tabel memakai `.data-table`.

3. **`PppoePage.tsx`** — dropdown router → `.field`; counter tab → `.counter-pill`; tab → `.tab-active`/`.tab-idle`; `text-slate-100` → `text-ink-800 dark:text-ink-100`; badge profil → `.badge-brand`; blok JSX yatim akibat edit parsial dibersihkan.

4. **`TicketsPage.tsx`** — tab aktif `text-white` → `.tab-active`; form/select → `.field`; tombol → `.btn-ghost`/`.btn-primary`; badge prioritas/status/lead → `.badge-*`; bug `t.status === 'resolved' || 'closed'` dikoreksi menjadi `t.status === 'resolved' || t.status === 'closed'`; tag `<td>` dan `>` duplikat hasil edit parsial dibersihkan.

5. **`AgentsPage`, `InventoryPage`, `OltPage`, `SpeedBoostPage`, `SuspensionsPage`, `CustomersPage`, `PlansPage`, `PortalPage`, `InvoicesPage`, `PaymentsPage`, `DashboardHome`** — select gelap → `.field`; tombol `bg-slate-800` → `.btn-ghost`; `text-slate-100` → `text-ink-800 dark:text-ink-100`; hover baris tabel → `hover:bg-ink-50 dark:hover:bg-ink-800`; tooltip grafik → `bg-ink-800 dark:bg-ink-700`.

6. **`Navbar.tsx` / `Sidebar.tsx`** — migrasi ke token `brand`/`ink`; logo & item aktif sidebar memakai `brand-500/600/700`.

7. **Gradien** — `from-sky-500 to-indigo-600` → `from-brand-500 to-brand-700`; bar bandwidth → `from-brand-500 to-brand-700`; bar realisasi grafik → `from-brand-600 to-brand-400`.

**Verifikasi (output nyata):**
- `cd royalnet && npm run build` → `✓ 37 modules transformed` / `✓ built in 214ms` (0 error).
- `cd royalnet && npm run lint` → `Found 31 warnings and 0 errors` (semua warning `react-hooks/exhaustive-deps`, sudah ada sebelumnya).
- Audit grep `bg-slate-(800|900|950)` tanpa `dark:` di `royalnet/src/**/*.tsx` → **CLEAN**.
- Audit grep `text-(indigo|emerald|rose|amber|sky|red)-400` tanpa `dark:` → **CLEAN**.
- Audit grep `hover:text-slate-200` / `text-white` tanpa pasangan → **CLEAN**.
- `npx tsc --noEmit` (backend) → `TSC_EXIT=0`.
- `npm test` (backend) → `tests 103 / pass 103 / fail 0`.

---

### 2026-11-15 (revisi 1) — Perapihan Tema Cerah (Light Theme Polish)

**Tujuan:** seluruh dashboard tampil cerah, bersih, dan konsisten di mode light, tanpa merusak mode dark.

**Yang berubah:**

1. **`royalnet/src/index.css`**
   - Tambah `@theme` token brand (`--color-brand-*`).
   - Tambah `@layer base`: font smoothing, `::selection`, scrollbar tipis (light & dark).
   - Tambah `@layer components`: `.surface`, `.surface-muted`, `.field`, `.btn-primary`, `.btn-secondary`, `.data-table`, `.page-title`, `.page-subtitle`.

2. **`royalnet/src/components/Navbar.tsx`** — tombol Portal Pelanggan dinaikkan kontras (`text-indigo-700 dark:text-indigo-300`), spasi berlebih dihapus.

3. **`royalnet/src/components/Sidebar.tsx`** — item grup aktif `text-indigo-700 dark:text-indigo-300`, shadow tombol aktif `shadow-sm` (sebelumnya glow indigo pekat).

4. **`royalnet/src/pages/DashboardHome.tsx`**
   - Banner sambutan: gradien cerah `from-indigo-600 via-indigo-700 to-sky-600` + kartu status `bg-white/10 backdrop-blur-md`.
   - Kartu metrik, observability, grafik, dan panel permission: `bg-white dark:bg-slate-900/60` + `shadow-sm`.
   - Bar grafik target: `bg-slate-200 dark:bg-slate-800`; tooltip grafik: `bg-slate-900 text-white`.

5. **`royalnet/src/pages/InvoicesPage.tsx`, `PaymentsPage.tsx`, `CustomersPage.tsx`, `PlansPage.tsx`**
   - Input pencarian, select filter, dan form modal memakai permukaan putih (`bg-white dark:bg-slate-900`).
   - Tabel memakai pola `thead bg-slate-50` + `tbody divide-slate-100` + hover lembut.
   - Badge status memakai pasangan pastel (paid/issued/aktif/non-aktif).
   - Modal: overlay `bg-slate-900/50`, panel putih, tombol tutup `✕` (memperbaiki karakter mojibake lama).

6. **Halaman lain (`NetworkPage`, `PppoePage`, `OltPage`, `TicketsPage`, `InventoryPage`, `AgentsPage`, `SuspensionsPage`, `SpeedBoostPage`, `PortalPage`, `LoginPage`)**
   - Normalisasi otomatis: `bg-slate-900/60` → `bg-white dark:bg-slate-900/60`, `bg-slate-950/*` → `bg-slate-50 dark:bg-slate-950/*`, `divide-slate-800` → `divide-slate-100 dark:divide-slate-800`, `hover:bg-slate-800/30` → `hover:bg-slate-50/80 dark:hover:bg-slate-800/30`.
   - Warna alert: `bg-emerald-950/60`/`bg-red-950/60` → `bg-emerald-50 dark:bg-emerald-950/60` + teks `text-emerald-800 dark:text-emerald-300`.
   - Aksen status `text-*-400` diberi pasangan light `text-*-600 dark:text-*-400`.
   - Deduplikasi token kelas ganda dan pemulihan base light yang hilang akibat transformasi massal.

7. **Judul halaman (`<h2>`) & subjudul (`<p>`)** di seluruh `pages/*.tsx` diberi warna eksplisit: `text-slate-900 dark:text-white` untuk judul, `text-slate-500 dark:text-slate-400` untuk subjudul (28 token).

8. **Pembersihan**
   - Hapus file duplikat `royalnet/src/pages/DashboardHome copy.tsx`.
   - Hapus seluruh komentar pada **seluruh** file `.tsx`/`.ts`/`.css` di `royalnet/src/` — termasuk `api/client.ts` (15 baris komentar) dan `App.css`. Verifikasi akhir: `remaining comment lines: 0`.
   - Hapus BOM (`\uFEFF`) pada file yang masih menyimpannya.

**Skrip bantu (sudah dihapus setelah dipakai):**
`stripFrontendComments.ts`, `applyBrightTheme.ts`, `brightenStatusColors.ts`, `dedupeTailwindClasses.ts`, `fixConflictingDarkClasses.ts`, `normalizeNeutralTokens.ts`, `collapseColorFamilies.ts`, `collapseColorFamiliesV2.ts`, `restoreMissingLightBases.ts`, `restoreLightBasesV2.ts`–`V4.ts`, `refineButtonContrast.ts`, `brightenAccentTokens.ts`, `finalDedupe.ts`, `dedupeTemplateClasses.ts`, `fixPortalTernary.ts`, `polishPaymentsPage.ts`, `polishPaymentsTable.ts`, `polishPageShells.ts` — semuanya pernah ada di `src/scripts/` lalu dihapus agar `npx tsc --noEmit` tetap bersih.

**Verifikasi (output nyata):**
- `cd royalnet && npm run build` → `✓ 37 modules transformed` / `✓ built in 167ms` (0 error).
- `cd royalnet && npm run lint` → `Found 32 warnings and 0 errors` (warning `react-hooks/exhaustive-deps` sudah ada sebelum perubahan ini).
- `npx tsc --noEmit` (backend) → `TSC_EXIT=0`.
- `npm test` (backend) → `tests 103 / pass 103 / fail 0`.
- Tidak ada perubahan pada `db/` maupun logika bisnis backend.

---

## 4. Checklist Sebelum Mengubah Tampilan

1. Baca tabel prinsip di §1 — jangan menulis `bg-slate-800/900/950` tanpa `dark:`.
2. Utamakan kelas komponen dari `index.css` (`.surface`, `.field`, `.data-table`, `.btn-*`, `.badge-*`, `.tab-*`, `.counter-pill`).
3. Pastikan setiap kelas `dark:*` punya pasangan light (mis. `text-ink-500 dark:text-ink-400`).
4. **Jangan** memproses kelas di dalam ternary/template literal dengan regex massal — edit manual per blok, lalu jalankan build.
5. Jangan menambah komentar di file frontend; dokumentasikan di sini.
6. Jangan menambah logika bisnis / perhitungan uang di frontend — ambil dari API.
7. Jalankan `cd royalnet && npm run build` dan pastikan **0 error** sebelum selesai.
8. Jalankan audit grep: `bg-slate-(800|900|950)` tanpa `dark:` harus **0 hasil**.
9. Catat perubahan pada bagian §3 (tanggal, file, alasan) di commit yang sama.

---

## 5. Referensi Terkait

- `.clinerules` §11 — batas frontend vs backend.
- `docs/project-structure.md` — peta folder.
- `docs/roadmap.md` — fase pengembangan (UI masuk Fase 2 & Fase 10).
- `docs/agent-handoff.md` — prompt handoff per fase untuk sesi agent berikutnya.

