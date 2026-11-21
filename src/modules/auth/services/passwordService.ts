/**
 * Password hashing memakai scrypt bawaan Node (`node:crypto`).
 * ---------------------------------------------------------------------------
 * Format tersimpan: $scrypt$N$r$p$<saltB64>$<hashB64>
 * - Tidak ada dependency baru (aturan .clinerules: minta izin bila menambah).
 * - Parameter N=16384,r=8,p=1 (OWASP 2024 baseline scrypt).
 * - Verifikasi memakai timingSafeEqual (anti timing attack).
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';

const scrypt = promisify(scryptCallback) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAXMEM = 64 * 1024 * 1024;
const PREFIX = 'scrypt';

/** Hash password menjadi string tersimpan. */
export async function hashPassword(plain: string): Promise<string> {
  if (plain.length < 8) {
    throw new AppError(
      ERROR_CODES.VALIDATION_FAILED,
      422,
      'Password minimal 8 karakter',
    );
  }
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(plain, salt, KEY_LENGTH, { ...PARAMS, maxmem: MAXMEM });

  return [
    '',
    PREFIX,
    String(PARAMS.N),
    String(PARAMS.r),
    String(PARAMS.p),
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/**
 * Verifikasi password terhadap hash tersimpan.
 * Mengembalikan false (bukan melempar) untuk input/hash yang tidak cocok,
 * agar pemanggil tidak bisa membedakan "user tidak ada" vs "password salah".
 */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parsed = parseStored(stored);
  if (parsed === null) return false;

  try {
    const derived = await scrypt(plain, parsed.salt, parsed.hash.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: MAXMEM,
    });
    if (derived.length !== parsed.hash.length) return false;
    return timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}

interface ParsedHash {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

function parseStored(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  // ['', 'scrypt', N, r, p, salt, hash]
  if (parts.length !== 7 || parts[1] !== PREFIX) return null;

  const N = Number.parseInt(parts[2] ?? '', 10);
  const r = Number.parseInt(parts[3] ?? '', 10);
  const p = Number.parseInt(parts[4] ?? '', 10);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return null;
  if (N < 2 || N > 1_048_576 || r < 1 || r > 32 || p < 1 || p > 16) return null;

  try {
    const salt = Buffer.from(parts[5] ?? '', 'base64');
    const hash = Buffer.from(parts[6] ?? '', 'base64');
    if (salt.length === 0 || hash.length === 0) return null;
    return { N, r, p, salt, hash };
  } catch {
    return null;
  }
}
