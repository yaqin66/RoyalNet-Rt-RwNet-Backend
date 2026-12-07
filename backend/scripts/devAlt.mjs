#!/usr/bin/env node
/**
 * dev-alt.mjs -- jalankan `npm run dev` di port lain (default 5001) supaya bisa
 * dipakai BERSAMAAN dengan PM2 (`billing-api` memakai 5000).
 *
 * Kenapa tidak "set PORT" di package.json: sintaks itu hanya jalan di cmd.exe,
 * bukan PowerShell maupun Linux/macOS. Skrip ini menyalakan proses anak dengan
 * env warisan + PORT yang ditimpa, jadi portable tanpa menambah dependency
 * (`cross-env`).
 *
 * Kenapa juga RUN_INLINE_WORKER=false: saat PM2 hidup, `billing-worker` sudah
 * menjadi konsumen antrean BullMQ. Menjalankan worker kedua berarti dua
 * konsumen memperebutkan job MikroTik yang sama (lihat ecosystem.config.cjs).
 *
 * PEMAKAIAN
 *   npm run dev:alt                 # http://localhost:5001
 *   npm run dev:alt -- 5002         # port lain
 *   DEV_ALT_INLINE_WORKER=true npm run dev:alt   # paksa worker inline
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');

const portArg = process.argv.slice(2).find((arg) => /^\d+$/.test(arg));
const port = Number(portArg ?? process.env.DEV_ALT_PORT ?? 5001);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`[dev:alt] port tidak valid: ${portArg ?? process.env.DEV_ALT_PORT}`);
  process.exit(1);
}

const mainPort = Number(process.env.PORT ?? 5000);
if (port === mainPort) {
  console.error(`[dev:alt] port ${port} sama dengan PORT utama; justru akan bentrok.`);
  console.error('[dev:alt] pakai port lain, misalnya: npm run dev:alt -- 5001');
  process.exit(1);
}

// ts-node-dev dipanggil lewat bin Node (`lib/bin.js`), bukan shim .cmd/.sh,
// supaya tidak bergantung pada shell maupun nama per OS. Path bin dibaca dari
// package.json paket agar tidak rapuh terhadap perubahan versi.
const tsNodeDevPkg = path.join(backendDir, 'node_modules', 'ts-node-dev', 'package.json');
if (!existsSync(tsNodeDevPkg)) {
  console.error('[dev:alt] ts-node-dev tidak ditemukan. Jalankan `npm install` dulu.');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(tsNodeDevPkg, 'utf8'));
const binEntry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['ts-node-dev'];
if (!binEntry) {
  console.error('[dev:alt] entri bin ts-node-dev tidak ada di package.json paketnya.');
  process.exit(1);
}

const tsNodeDev = path.join(path.dirname(tsNodeDevPkg), binEntry);
if (!existsSync(tsNodeDev)) {
  console.error(`[dev:alt] bin ts-node-dev tidak ditemukan di ${tsNodeDev}`);
  process.exit(1);
}

console.log(`[dev:alt] menjalankan dev di port ${port} (port ${mainPort} milik PM2 tetap utuh).`);
console.log('[dev:alt] arahkan frontend ke http://localhost:' + port);

const child = spawn(
  process.execPath,
  [tsNodeDev, '--respawn', '--transpile-only', 'src/server.ts'],
  {
    cwd: backendDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(port),
      // PM2's billing-worker already consumes the queue when it is running.
      RUN_INLINE_WORKER: process.env.DEV_ALT_INLINE_WORKER ?? 'false',
    },
  },
);

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
