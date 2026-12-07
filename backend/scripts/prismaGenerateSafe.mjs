#!/usr/bin/env node
/**
 * prisma-generate-safe.mjs -- jalankan `prisma generate` tanpa terkena
 * EPERM di Windows.
 *
 * MASALAH
 *   Prisma menulis engine ke
 *     node_modules/.prisma/client/query_engine-windows.dll.node
 *   dengan cara: tulis ke `<file>.tmp<pid>` lalu `rename()` menimpa file asli.
 *   Windows mengunci file .dll yang sudah di-memory-map oleh proses berjalan,
 *   jadi rename gagal:
 *
 *     EPERM: operation not permitted, rename
 *     '...query_engine-windows.dll.node.tmp22248' ->
 *     '...query_engine-windows.dll.node'
 *
 *   Biasanya yang memegang DLL itu adalah proses PM2 (`billing-api`,
 *   `billing-worker`) yang sedang melayani request.
 *
 * PERILAKU
 *   1. Cari proses yang memegang DLL. Kalau ada -> berhenti dengan pesan
 *      berisi PID, dan JANGAN mematikan apa pun secara diam-diam (mematikan
 *      API membuat web 502 tanpa peringatan).
 *   2. Kalau tidak ada yang memegang -> jalankan `prisma generate`.
 *   3. Kalau EPERM tetap muncul, ulangi sekali. Bila masih gagal, tampilkan
 *      penyebab dan solusinya.
 *   4. Bersihkan sisa `query_engine-windows.dll.node.tmp*` dari percobaan
 *      yang gagal (hanya setelah tidak ada proses yang memegangnya).
 *
 * PEMAKAIAN
 *   node scripts/prismaGenerateSafe.mjs            # normal
 *   node scripts/prismaGenerateSafe.mjs --force    # lewati pemeriksaan pemegang
 *
 * Dipakai `npm run deploy:build`. Untuk deploy lengkap pakai
 * `npm run deploy:reload` (stop -> generate -> build -> start).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');
const prismaClientDir = path.join(backendDir, 'node_modules', '.prisma', 'client');
const ENGINE_DLL = 'query_engine-windows.dll.node';
const ENGINE_PATH = path.join(prismaClientDir, ENGINE_DLL);
const RETRY_DELAY_MS = 1500;
const RELEASE_POLL_MS = 400;
const RELEASE_TIMEOUT_MS = 8000;

const force = process.argv.includes('--force');
const isWindows = process.platform === 'win32';

/** Potongan command line -> label yang dikenal pengguna. */
const PROCESS_LABELS = {
  'billing-api': 'billing-api',
  'billing-worker': 'billing-worker',
  'server.js': 'billing-api',
  'worker-entry.js': 'billing-worker',
};

function labelFor(cmdLine = '') {
  const normalized = cmdLine.toLowerCase();
  for (const [needle, label] of Object.entries(PROCESS_LABELS)) {
    if (normalized.includes(needle)) return label;
  }
  return null;
}

/** Proses yang memegang DLL engine. Kosong bila tidak ada / tidak bisa dicek. */
function findEngineHolders() {
  if (!isWindows || !existsSync(ENGINE_PATH)) return [];

  const holders = [];

  // `tasklist /m` mencetak daftar modul BERSAMBUNG: kolom modul melanjutkan
  // baris berikutnya yang diawali spasi (tanpa nama image). Jadi modul harus
  // dicari di seluruh keluaran, lalu PID-nya ditelusuri mundur.
  let pid = null;
  try {
    const out = execFileSync('tasklist', ['/fi', 'imagename eq node.exe', '/m'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      const lower = line.toLowerCase();
      if (lower.includes('node.exe')) {
        const match = line.match(/^\s*node\.exe\s+(\d+)/i);
        pid = match ? Number(match[1]) : null;
        continue;
      }
      if (pid !== null && lower.includes(ENGINE_DLL)) {
        if (!holders.some((item) => item.pid === pid)) holders.push({ pid, label: null });
      }
    }
  } catch {
    // tasklist bisa ditolak oleh policy; biarkan kosong.
  }

  // Pelengkap: label billing-api / billing-worker dari command line (best-effort).
  if (holders.length > 0) {
    const scripts = pm2ScriptNames(holders.map((item) => item.pid));
    for (const holder of holders) {
      holder.label = labelFor(scripts.get(holder.pid) ?? '');
    }
  }

  return holders;
}

function listStaleTempFiles() {
  try {
    return readdirSync(prismaClientDir).filter((name) => name.startsWith(`${ENGINE_DLL}.tmp`));
  } catch {
    return [];
  }
}

/**
 * Nama app PM2 untuk PID tertentu.
 *
 * Command line proses anak PM2 hanyalah `...ProcessContainerFork.js` (tidak
 * menyebut nama app), sedangkan `Get-CimInstance`/`wmic` butuh hak admin atau
 * sudah dihapus di Windows 11 24H2+. Urutan PID juga tidak bisa dipakai karena
 * PID baru tidak selalu lebih besar. Solusinya `pm2 jlist` (JSON): setiap app
 * membawa `name` dan `pid` sekaligus.
 */
function pm2ScriptNames(pids) {
  const map = new Map();
  if (!isWindows || pids.length === 0) return map;

  let out = '';
  try {
    // Satu string perintah (bukan value + args) supaya tidak memicu
    // DEP0190: argumen tidak di-escape ketika shell: true dipakai.
    out = execFileSync('pm2 jlist', {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: true,
    });
  } catch {
    return map;
  }

  try {
    const apps = JSON.parse(out.trim() || '[]');
    for (const app of apps) {
      const name = app?.name;
      const pid = Number(app?.pid);
      if (name && PROCESS_LABELS[name] && pids.includes(pid)) map.set(pid, name);
    }
  } catch {
    // pm2 tidak tersedia / keluaran bukan JSON; label dibiarkan kosong.
  }
  return map;
}

function describeHolders(holders) {
  return holders.map((h) => (h.label ? `PID ${h.pid} (${h.label})` : `PID ${h.pid}`)).join(', ');
}

function printBlockedByHolders(holders) {
  console.error(`\n[prisma-generate] ${ENGINE_DLL} sedang dipakai ${describeHolders(holders)}.`);
  console.error('                Windows mengunci DLL engine yang sudah dimuat proses berjalan,');
  console.error('                sehingga Prisma tidak bisa menimpanya (EPERM: rename).');
  console.error('\nHentikan dulu prosesnya:');
  console.error('    npm run pm2:stop');
  console.error('lalu ulangi:');
  console.error('    npm run deploy:build && npm run pm2:start');
  console.error('\nAtau pakai satu perintah yang urutannya sudah benar:');
  console.error('    npm run deploy:reload\n');
}

function runPrismaGenerate() {
  // Node >= 18.20/20.12 menolak spawnSync('npx.cmd') tanpa shell: EINVAL.
  // Windows butuh shell untuk me-resolve .cmd; Linux memakai shell hanya bila
  // memang diperlukan, jadi npx dipanggil langsung di sana.
  const command = isWindows ? 'npx.cmd prisma generate' : 'npx';
  const args = isWindows ? [] : ['prisma', 'generate'];
  const result = spawnSync(command, args, {
    cwd: backendDir,
    stdio: 'inherit',
    windowsHide: true,
    shell: isWindows,
  });
  return result.status ?? 1;
}

function cleanStaleTempFiles() {
  for (const name of listStaleTempFiles()) {
    try {
      rmSync(path.join(prismaClientDir, name), { force: true });
      console.log(`[prisma-generate] menghapus sisa ${name}`);
    } catch {
      console.warn(`[prisma-generate] tidak dapat menghapus ${name} (diabaikan)`);
    }
  }
}

async function main() {
  if (force) {
    console.log('[prisma-generate] --force dipakai, pemeriksaan pemegang DLL dilewati.');
  }

  // Proses yang masih ONLINE di PM2 adalah penghalang sungguhan -> langsung
  // dilaporkan. Proses yang baru berhenti melepas DLL beberapa ratus
  // milidetik kemudian, jadi hanya itu yang layak ditunggu.
  let holders = force ? [] : findEngineHolders();
  const deadline = Date.now() + RELEASE_TIMEOUT_MS;
  while (
    !force &&
    holders.length > 0 &&
    holders.every((h) => !h.label) &&
    Date.now() < deadline
  ) {
    await delay(RELEASE_POLL_MS);
    holders = findEngineHolders();
  }

  if (holders.length > 0) {
    printBlockedByHolders(holders);
    process.exitCode = 1;
    return;
  }

  cleanStaleTempFiles();

  let status = runPrismaGenerate();
  if (status !== 0) {
    // Proses bisa mulai memegang DLL di antara pemeriksaan dan generate.
    const nowHolders = findEngineHolders();
    if (nowHolders.length > 0) {
      printBlockedByHolders(nowHolders);
      process.exitCode = 1;
      return;
    }

    console.warn(`[prisma-generate] percobaan pertama gagal (exit ${status}), mencoba sekali lagi...`);
    await delay(RETRY_DELAY_MS);
    cleanStaleTempFiles();
    status = runPrismaGenerate();
    if (status !== 0) {
      console.error('\n[prisma-generate] prisma generate masih gagal.');
      console.error('Kemungkinan penyebab lain:');
      console.error('  - antivirus / Windows Defender sedang memindai folder node_modules');
      console.error('  - Prisma Studio atau editor lain membuka file engine');
      console.error('  - izin (ACL) pada node_modules/.prisma tidak mengizinkan penulisan');
      console.error('\nCoba: npm run pm2:stop, tutup Prisma Studio, lalu ulangi perintah ini.\n');
    }
  }

  if (status === 0) cleanStaleTempFiles();
  process.exitCode = status;
}

main().catch((error) => {
  console.error(`[prisma-generate] gagal tak terduga: ${error?.message ?? error}`);
  process.exitCode = 1;
});
