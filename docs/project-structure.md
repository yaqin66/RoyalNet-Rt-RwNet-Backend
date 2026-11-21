# RoyalNet — Project Structure & Layer Rules

> Sumber kebenaran struktur. Jika kode menyimpang, buat PR untuk menyesuaikan
> kode (bukan dokumen ini) kecuali perubahan memang disetujui.

## 1. Folder Tree

```
system_billing_royalNet/
├── .clinerules                     # guardrails AI (CORE)
├── .env.example                    # SEMUA variabel env, tanpa secret asli
├── package.json
├── tsconfig.json                   # strict: true
├── db/
│   ├── init.sql                    # DDL kanonik (tervalidasi, idempotent)
│   ├── smoke-test.sql              # 11 uji perilaku skema
│   └── migrations/
│       └── 0001_example_add_column.sql   # migrasi baru, additif saja
├── docs/
│   ├── system-architecture.md      # buku suci
│   ├── project-structure.md        # file ini
│   └── queueing-architecture.md    # BullMQ & rate limiting
├── scripts/
│   ├── db-reset.sh                 # drop+create+init+smoke (DEV SAJA)
│   └── seed-demo.ts
└── src/
    ├── app.ts                      # bootstrap Fastify/Express
    ├── server.ts                   # entrypoint HTTP
    ├── worker.ts                   # entrypoint worker (proses terpisah)
    ├── config/
    │   ├── env.ts                  # parsing + validasi env (fail fast)
    │   └── constants.ts            # ambang optik, SLA, dsb.
    ├── core/
    │   ├── database/
    │   │   ├── pool.ts             # ekspor `pg.Pool` tunggal
    │   │   └── transaction.ts      # withTransaction(fn) - BEGIN/COMMIT/ROLLBACK
    │   ├── queue/
    │   │   ├── connection.ts       # koneksi ioredis untuk BullMQ
    │   │   ├── queues.ts           # definisi nama queue + defaultJobOptions
    │   │   └── publisher.ts        # enqueue dari outbox
    │   ├── errors/
    │   │   ├── AppError.ts
    │   │   └── errorCodes.ts
    │   ├── http/
    │   │   ├── authGuard.ts
    │   │   └── requestContext.ts
    │   ├── logger.ts
    │   └── utils/
    │       ├── money.ts            # SATU-SATUNYA pembulatan rupiah
    │       ├── dates.ts            # Asia/Jakarta, addMonths, endOfMonth
    │       └── ids.ts              # generator INV-*, TKT-*, WO-*, LEAD-*
    ├── modules/
    │   ├── identity/               # users, roles, auth
    │   │   ├── controllers/  dao/  routes/  services/
    │   ├── customers/
    │   ├── billing/
    │   │   ├── controllers/  dao/  routes/  services/
    │   │   └── services/InvoiceService.ts
    │   ├── payments/
    │   │   ├── controllers/PaymentWebhookController.ts
    │   │   ├── dao/InvoiceDao.ts  PaymentDao.ts
    │   │   ├── routes/payment.routes.ts
    │   │   └── services/PaymentWebhookService.ts   # REFERENSI POLA
    │   ├── agents/                 # wallet + komisi
    │   ├── network/                # router, isolir, boost, fup
    │   │   ├── dao/  routes/  services/NetworkActionService.ts
    │   │   └── workers/NetworkActionWorker.ts
    │   ├── olt/                    # snmp, ssh provision
    │   ├── gis/                    # pops/odc/odp, registration
    │   ├── tickets/
    │   ├── inventory/
    │   └── notifications/          # whatsapp
    ├── integrations/               # HANYA dipanggil worker
    │   ├── mikrotik/
    │   │   ├── MikroTikClient.ts   # login sekali per batch, /quit di finally
    │   │   └── commands.ts
    │   ├── olt/
    │   │   ├── SnmpPoller.ts
    │   │   └── OltSshProvisioner.ts
    │   ├── payment-gateway/
    │   │   ├── midtrans.ts
    │   │   ├── moota.ts
    │   │   └── cekmutasi.ts
    │   └── whatsapp/
    │       ├── BaileysGateway.ts
    │       └── WablasGateway.ts
    ├── queues/                     # kontrak job (payload type)
    │   └── contracts.ts
    └── workers/
        ├── outboxPublisher.worker.ts
        ├── network.worker.ts
        ├── billing.worker.ts
        ├── oltPoller.worker.ts
        ├── whatsapp.worker.ts
        └── commission.worker.ts
```

## 2. Aturan Layer (HARUS)

| Layer | Boleh | Dilarang |
|---|---|---|
| `routes` | definisi path, schema validasi, `authGuard` | SQL, aturan bisnis |
| `controllers` | parse `request`, panggil service, set status code | SQL, transaksi |
| `services` | aturan bisnis, transaksi, panggil DAO + queue publisher | `req`/`res`, SQL mentah (kecuali dalam `withTransaction`) |
| `dao` | SQL parameterized, mapping ke `Row` interface | aturan bisnis, enqueue queue |
| `integrations` | I/O eksternal | tulis DB bisnis |
| `workers` | konsumsi queue, panggil service/integrasi | diakses langsung dari route |

## 3. Transaksi (`withTransaction`)

```ts
// src/core/database/transaction.ts
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
```
Semua service yang menyentuh >1 tabel WAJIB memakai `withTransaction`.
Lock baris dengan `SELECT ... FOR UPDATE` untuk: `invoices`, `agent_wallets`,
`customers` (perpanjangan), `optical_points` (kapasitas port), stok consumable.

## 4. Naming File

| Jenis | Contoh |
|---|---|
| Route | `payment.routes.ts` |
| Controller | `PaymentWebhookController.ts` |
| Service | `PaymentWebhookService.ts` |
| DAO | `InvoiceDao.ts`, `PaymentDao.ts` |
| Worker | `network.worker.ts` |
| DTO/Row | `PaymentRow`, `InvoiceRow` (interface, di file DAO) |

## 5. Urutan Bootstrap (agar tidak salah kaprah)

1. `config/env.ts` — fail fast bila env kurang.
2. `core/database/pool.ts` — satu pool (`max` <= 20 per proses).
3. `core/queue/queues.ts` — Queue object dibuat sekali, dipakai bersama.
4. HTTP (`app.ts`) dan Worker (`worker.ts`) dijalankan **sebagai proses terpisah**
   (`npm run start` vs `npm run worker`), agar CPU worker tidak mengganggu HTTP.
