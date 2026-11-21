/**
 * JWT HS256 minimal memakai `node:crypto` (tanpa dependency jsonwebtoken).
 * ---------------------------------------------------------------------------
 * Hanya algoritma HS256 yang didukung — `alg` di header DITOLAK bila bukan
 * HS256 (mencegah serangan "alg: none" / algorithm confusion).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';

export interface JwtPayload {
  /** subject = users.public_id (UUID), bukan PK internal. */
  readonly sub: string;
  /** user_role: staff | customer | agent */
  readonly role: string;
  /** permission yang dimiliki (dari roles.permissions_json). */
  readonly perms: readonly string[];
  /** Token ID (untuk korelasi/log; bukan rahasia). */
  readonly jti: string;
  /** Issued at (detik epoch). */
  readonly iat: number;
  /** Expiry (detik epoch). */
  readonly exp: number;
}

const ALG = 'HS256';
const HEADER = base64UrlEncode(JSON.stringify({ alg: ALG, typ: 'JWT' }));
/** Toleransi clock skew saat verifikasi (detik). */
const CLOCK_SKEW_SECONDS = 30;

export function signJwt(
  payload: Omit<JwtPayload, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const body: JwtPayload = {
    ...payload,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(body));
  const signature = sign(`${HEADER}.${encodedPayload}`, secret);
  return `${HEADER}.${encodedPayload}.${signature}`;
}

/**
 * Verifikasi JWT. Melempar AppError(UNAUTHORIZED) untuk semua kasus gagal —
 * pemanggil tidak boleh membedakan alasan (mencegah information leak).
 */
export function verifyJwt(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw unauthorized();

  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  // 1. Tolak algoritma selain HS256 SEBELUM memverifikasi signature.
  const header = safeJson<{ alg?: unknown; typ?: unknown }>(headerPart);
  if (header === null || header.alg !== ALG) throw unauthorized();

  // 2. Verifikasi signature constant-time.
  const expected = sign(`${headerPart}.${payloadPart}`, secret);
  const provided = Buffer.from(signaturePart, 'base64url');
  const expectedBuf = Buffer.from(expected, 'base64url');
  if (provided.length !== expectedBuf.length) throw unauthorized();
  if (!timingSafeEqual(provided, expectedBuf)) throw unauthorized();

  // 3. Klaim.
  const payload = safeJson<Partial<JwtPayload>>(payloadPart);
  if (payload === null) throw unauthorized();

  const { sub, role, perms, jti, iat, exp } = payload;
  if (typeof sub !== 'string' || sub === '') throw unauthorized();
  if (typeof role !== 'string' || role === '') throw unauthorized();
  if (!Array.isArray(perms) || perms.some((p) => typeof p !== 'string')) throw unauthorized();
  if (typeof jti !== 'string' || jti === '') throw unauthorized();
  if (typeof iat !== 'number' || typeof exp !== 'number') throw unauthorized();

  if (exp + CLOCK_SKEW_SECONDS < nowSeconds) throw unauthorized();

  return {
    sub,
    role,
    perms: perms as string[],
    jti,
    iat,
    exp,
  };
}

// --- helpers ---------------------------------------------------------------

function sign(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

function base64UrlEncode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function safeJson<T>(base64Url: string): T | null {
  try {
    return JSON.parse(Buffer.from(base64Url, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

function unauthorized(): AppError {
  return new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
}
