# RoyalNet — Queueing & Concurrency Architecture

> **Prinsip #1:** tidak ada satu pun request HTTP / cron / webhook yang menulis ke
> RouterOS atau OLT secara langsung. Semua mutasi melewati **outbox → BullMQ →
> worker**, lalu worker berbicara ke perangkat dengan **rate limit per-perangkat**.
>
> Tujuan: **CCR2004 tidak boleh spike CPU** walaupun 400 pelanggan diisolir
> serentak pada tanggal 1, dan OLT tidak boleh drop SNMP saat polling.

## 1. Kenapa Outbox + BullMQ (bukan enqueue langsung)

| Masalah bila enqueue langsung dari webhook | Solusi dengan outbox |
|---|---|
| Redis restart → job hilang padahal invoice sudah `paid` | `outbox_events` ditulis **dalam transaksi SQL yang sama** dengan pembayaran |
| Redis down → webhook gagal → provider retry → data ganda | Webhook tetap sukses (DB committed), publisher menyusul |
| Tidak ada jejak audit aksi jaringan | `outbox_events` + `network_action_jobs` menyimpan riwayat |
| Ingin membatalkan aksi sebelum dieksekusi | cukup `publish_state='skipped'` |

```
[HTTP webhook / cron]                    [worker proses terpisah]
   BEGIN -----------------------------┐
     ...mutasi uang & state...        │
     INSERT outbox_events ────────────┤ COMMIT
   COMMIT ----------------------------┘
                                      │
                    outboxPublisher.worker (poll 1 dtk, FOR UPDATE SKIP LOCKED)
                                      │
                        queue.add(job, { jobId: dedupeKey })
                                      │
                                   Redis (BullMQ)
                                      │
                    network.worker  (concurrency per-router = 1)
                                      │
                     MikroTikClient (login sekali per batch)
```

**Kontrak dedupe:** `outbox_events.dedupe_key` UNIQUE + BullMQ `jobId` unik ⇒
satu invoice tidak bisa menghasilkan dua job un-isolir.

## 2. Definisi Queue

| Queue | Concurrency | Rate limit | Eksekutor | Catatan |
|---|---|---|---|---|
| `network` | global 1, **per-router 1** | token bucket router | MikroTik API | Bottleneck utama. 1 job = 1 sesi API. |
| `olt-poll` | 2 (1 per OLT) | `poll_interval_sec` | SNMP GetBulk | Read-only, aman paralel antar-OLT. |
| `olt-provision` | 1 (1 per OLT) | tulis SSH serial | SSH | Konfigurasi ONT; serial per OLT. |
| `whatsapp` | 25 | `rate_per_minute` per device | Baileys/Wablas | Dipecah lagi per device (lihat §6). |
| `billing` | 1 | — | SQL | Generate invoice harian. |
| `commission` | 1 | — | SQL | Release saldo `held → available`. |
| `outbox` | 1 | — | SQL + Redis | Publisher. |

Semua worker memakai `stalledInterval` 30s agar job macet dikembalikan ke antrean.

## 3. Geometri Rate Limiting MikroTik (KUNCI ANTI-SPIKE)

CCR2004 dengan RouterOS API sangat sensitif terhadap jumlah request/detik,
**terutama** operasi tulis (`/ppp/secret/set`, `/ip/firewall/address-list/add`).
Konfigurasi diambil dari DB per router, bukan hardcode:

```
network_routers.rate_limit_per_sec     -- default 5 (tulis/detik)
network_routers.max_concurrent_jobs    -- default 1  (sesi API paralel)
network_routers.min_write_interval_ms  -- default 250 (jeda antar tulis)
network_routers.api_conn_timeout_ms    -- default 8000
```

Tiga lapis pembatas yang WAJIB dipasang bersamaan:

### Lapis 1 — BullMQ global limiter
```ts
new Worker('network', processor, {
  connection,
  concurrency: 1,                       // satu perintah jaringan pada satu waktu
  limiter: { max: 5, duration: 1000 },  // maksimal 5 job/detik (konservatif)
});
```

### Lapis 2 — Token bucket per router di dalam job
```ts
// src/queues/ratelimit.ts
const lastWriteAt = new Map<string, number>();

export async function waitForRouterSlot(router: RouterConfig): Promise<void> {
  // 1) jeda minimum antar-tulis untuk router ini
  const last = lastWriteAt.get(router.kode) ?? 0;
  const wait = last + router.minWriteIntervalMs - Date.now();
  if (wait > 0) await sleep(wait);

  // 2) jeda ekstra bila CPU router tinggi (dari health check terakhir)
  if ((router.lastCpuLoadPct ?? 0) > 70) await sleep(2000);

  lastWriteAt.set(router.kode, Date.now());
}
```

### Lapis 3 — Satu sesi API per job, banyak perintah per sesi
```ts
export class MikroTikClient {
  async runBatch(commands: WriteCommand[]): Promise<void> {
    const conn = await this.connect();          // 1x login
    try {
      for (const cmd of commands) {
        await waitForRouterSlot(this.router);    // limiter per tulis
        await conn.write(cmd);                   // 1 perintah
      }
    } finally {
      await conn.close();                        // 1x logout
    }
  }
}
```

**Angka acuan:** CCR2004 sanggup >3000 PPPoE secret, tetapi `set profile` massal
via API mulai menaikkan CPU sekitar 20 tulis/detik. Dengan 5 tulis/detik +
jeda 250 ms, 400 pelanggan ≈ 80 detik. Ini **dapat diterima** karena isolir
dijalankan bertahap pada jadwal dini hari, bukan dalam satu request pengguna.

## 4. Chunking & Fan-out untuk Isolir Massal

Cron isolir **tidak** membuat 400 job sekaligus. Polanya:

```
Cron (01:00)  ->  job "isolate.batch" (1 job)
                    |-- ambil kandidat dari v_isolate_candidates (LIMIT 50)
                    |-- per customer: INSERT network_action_jobs (idempotency_key)
                    |-- INSERT outbox_events (batch_ref)
                    `-- re-enqueue "isolate.batch" delay 5s bila masih ada sisa
```

Keuntungan: DB tidak dibanjiri 400 transaksi; bisa **dihentikan** di tengah
jalan; progres terlihat (`succeeded / total`); `jobId = idempotency_key`
membuat cron aman dipanggil dua kali.

**Pseudocode worker chunk:**
```ts
async function isolateBatch(job: Job) {
  const { routerId, batchRef } = job.data;

  // Ambil & KLAIM baris sekaligus: worker lain tidak akan mengambil baris sama.
  const rows = await db.query(`
    UPDATE network_action_jobs
       SET action_status = 'running', started_at = now(), attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM network_action_jobs
        WHERE network_router_id = $1
          AND action_status = 'queued'
          AND scheduled_at <= now()
        ORDER BY id
        LIMIT 50
        FOR UPDATE SKIP LOCKED
     )
     RETURNING id, customer_id, target_profile, idempotency_key
  `, [routerId]);

  if (rows.length === 0) return { done: true };

  const client = await MikroTikClient.forRouter(routerId);
  for (const row of rows.rows) {
    try {
      await waitForRouterSlot(client.router);
      await client.setPppProfile(row.customer_id, row.target_profile);
      await db.query(
        `UPDATE network_action_jobs
            SET action_status='succeeded', finished_at=now() WHERE id=$1`, [row.id]);
    } catch (err) {
      await db.query(`
        UPDATE network_action_jobs
           SET action_status = CASE WHEN attempts >= max_attempts
                                    THEN 'dead_letter' ELSE 'queued' END,
               error_code = $2, error_message = $3,
               scheduled_at = now() + (attempts * INTERVAL '30 seconds')
         WHERE id = $1`, [row.id, classify(err), String(err)]);
    }
  }

  // lanjutkan batch berikutnya tanpa menahan worker
  await networkQueue.add('isolate.batch', { routerId, batchRef },
                         { delay: 5_000, jobId: `${batchRef}:${Date.now()}` });
}
```

> `FOR UPDATE SKIP LOCKED` = beberapa worker tidak saling tumpang tindih.

## 5. Topologi Worker (proses terpisah)

```bash
npm run start           # HTTP API (CPU rendah)
npm run worker          # semua worker dalam 1 proses (dev)
# produksi, pisahkan sesuai beban:
npm run worker:network  # satu-satunya pemegang kredensial router
npm run worker:olt
npm run worker:whatsapp
```

### 5.1 TrafficSnapshotWorker (pengisi dashboard)

`src/workers/trafficSnapshot.worker.ts` berjalan di dalam `npm run worker` dan
mengisi tabel `traffic_snapshots` (migrasi `db/migrations/0001_traffic_snapshots.sql`):

| Aspek | Nilai |
|---|---|
| Interval sampling | `TRAFFIC_SNAPSHOT_INTERVAL_MS` (default 60.000 ms) |
| Retensi | `TRAFFIC_SNAPSHOT_RETENTION_HOURS` (default 168 jam = 7 hari) |
| Kill switch | `TRAFFIC_SNAPSHOT_ENABLED=false` mematikan worker |
| Sesi RouterOS | **satu sesi per router per putaran**, `close()` di `finally` |
| Serialisasi | router diproses berurutan (tidak `Promise.all` ke satu router) |
| Sumber interface | `listPppActiveSessions()` → `monitorInterfaceTraffic(<username>)` |

Konsekuensi arsitektur: dashboard **tidak pernah** memanggil MikroTik saat halaman
dibuka. `GET /system/metrics` hanya membaca agregat dari PostgreSQL
(`network_routers`, `pppoe_sessions`, `traffic_snapshots`, `invoices`,
`revenue_targets`). Menambah router baru cukup menambah baris di
`network_routers`; angka dashboard otomatis ikut tanpa mengubah kode.

HTTP API **tidak pernah** memegang kredensial router; hanya worker yang membaca
`network_routers.api_password_ref` dari environment.

## 6. WhatsApp: 3 Lapis Agar Nomor Tidak Di-banned

| Lapis | Mekanisme | Sumber nilai |
|---|---|---|
| Antrean harian | batas pesan/hari per device, reset 00:00 WIB | `whatsapp_devices.daily_limit` |
| Rate per device | BullMQ `limiter` per queue device | `whatsapp_devices.rate_per_minute` |
| Jeda manusiawi | random 3–8 detik antar pesan | konfigurasi kode |

**Priority (BullMQ `priority`: 1 = tertinggi):**

```
1 critical : OTP, pemberitahuan isolir
2 high     : resi pembayaran
3 normal   : tagihan H-1 / H-3
4 low      : broadcast promo
```

```ts
const device = await pickDefaultDevice();            // session_status='connected'
const worker = new Worker('whatsapp', async (job) => {
  const { messageRef, phone, body } = job.data;

  // KLAIM: hanya satu worker yang boleh mengirim message_ref ini
  const claimed = await db.query(`
    UPDATE whatsapp_message_logs
       SET message_status = 'processing', attempts = attempts + 1
     WHERE message_ref = $1
       AND attempts < max_attempts
       AND message_status IN ('queued', 'retrying')
     RETURNING id`, [messageRef]);
  if (claimed.rowCount === 0) return { skipped: true };

  await sleep(randomInt(3000, 8000));                  // jeda manusiawi
  const res = await gateway.send(phone, body);

  await db.query(`
    UPDATE whatsapp_message_logs
       SET message_status = $2, provider_message_id = $3,
           sent_at    = CASE WHEN $2='sent'   THEN now() ELSE sent_at END,
           failed_at  = CASE WHEN $2='failed' THEN now() ELSE failed_at END,
           failure_reason = $4
     WHERE id = $1`,
    [claimed.rows[0].id, res.ok ? 'sent' : 'failed', res.id, res.error]);
}, {
  connection,
  concurrency: 5,
  limiter: { max: device.ratePerMinute, duration: 60_000 },
});
```

**Anti-duplikat:** `message_ref` UNIQUE + klaim `UPDATE ... WHERE status IN (...)`
berarti retry job tidak mengirim pesan yang sudah terkirim.

## 7. Polling OLT: Jadwal Bertingkat & Backpressure

```ts
for (const olt of olts) {
  await oltPollQueue.add('poll.olt', { oltId: olt.id }, {
    repeat: { every: olt.pollIntervalSec * 1000 },
    jobId: `poll:${olt.id}`,        // idempoten: satu jadwal per OLT
  });
}
```

Di dalam job:
1. `snmp_max_repetitions` dari DB (default 20); turunkan ke 10 bila
   `health_status='degraded'`.
2. Satu `INSERT ... SELECT unnest($1::numeric[])` per OLT (bukan 400 INSERT).
3. `UPDATE ... FROM (VALUES ...)` hanya untuk baris yang berubah.
4. Auto-ticket lewat outbox (tidak diproses inline).

## 8. Kegagalan & Pemulihan

| Skenario | Penanganan |
|---|---|
| Router tidak bisa dihubungi | job gagal → `queued` dengan backoff, retry maks 5 |
| Router CPU tinggi | `last_cpu_load_pct > 70` → jeda 2s/tulis; > 90 → jadwal ulang 5 menit |
| Worker mati saat job berjalan | BullMQ `stalled` → job dikembalikan; worker idempoten (baca state dulu) |
| Redis mati | outbox menumpuk (`pending`), publisher mengejar setelah Redis pulih |
| Aksi sudah diterapkan manual | worker membandingkan state (`/ppp/secret/print`) → `skipped` |
| Webhook duplikat | `payments.provider_transaction_id` UNIQUE + outbox `dedupe_key` |

**Reconciler (harian 03:00):** membandingkan isi RouterOS dengan
`customers.isolate_status`; selisih → buat `network_action_jobs` koreksi.

## 9. Monitoring Minimal

| Metrik | Ambang | Aksi |
|---|---|---|
| `network` queue `waiting` | > 500 | naikkan interval cron / cek router |
| `network_action_jobs.action_status='dead_letter'` | > 0 | alert teknisi |
| `network_routers.last_cpu_load_pct` | > 70 | turunkan `rate_limit_per_sec` |
| `outbox_events` pending umur | > 5 menit | cek publisher/Redis |
| `whatsapp_message_logs.failed` rasio | > 10%/jam | ganti device / cek sesi |
| umur `optical_power_readings` terakhir | > 2x interval | cek OLT/SNMP |

## 10. Ringkasan Aturan yang Tidak Boleh Dilanggar

1. Route handler **tidak boleh** memanggil `MikroTikClient`/OLT secara langsung.
2. Tidak ada `Promise.all()` tanpa pembatas ke satu router/OLT.
3. Satu job jaringan = satu sesi API; login/logout seimbang di `finally`.
4. Setiap job **idempotent** (baca state sebelum menulis).
5. Semua rate limit berasal dari DB (`network_routers.*`, `whatsapp_devices.*`),
   bukan angka ajaib di kode.
6. Cron massal selalu **chunked** + `FOR UPDATE SKIP LOCKED`.
7. Efek turunan (notifikasi, tiket, komisi) ditulis ke `outbox_events` di
   transaksi yang sama, tidak dikirim langsung.
