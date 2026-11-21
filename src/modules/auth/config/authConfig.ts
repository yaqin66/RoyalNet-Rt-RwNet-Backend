/**
 * Konfigurasi auth — dibaca dari env, tanpa dependency baru.
 * ---------------------------------------------------------------------------
 * KEPUTUSAN TOKEN (Fase 2, docs/roadmap.md):
 *   - Access token  : JWT HS256 berumur pendek, disimpan di MEMORY frontend.
 *   - Refresh token : opaque random 256-bit, dikirim lewat httpOnly cookie.
 *   Alasan: localStorage rentan XSS; httpOnly cookie tidak dapat dibaca JS.
 *   Konsekuensi: perlu CSRF mitigation -> SameSite=Strict + cek Origin.
 */
import type { AppEnv } from '../../../config/env.js';

export interface AuthConfig {
  /** Rahasia penandatangan JWT. WAJIB >= 32 karakter. */
  readonly jwtSecret: string;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly cookieName: string;
  readonly cookieSecure: boolean;
  readonly cookieSameSite: 'strict' | 'lax' | 'none';
  readonly cookiePath: string;
  /** Jumlah percobaan login gagal sebelum akun dikunci sementara. */
  readonly maxFailedLogins: number;
  readonly lockMinutes: number;
}

const MIN_SECRET_LENGTH = 32;

export interface AuthEnvSource {
  readonly [key: string]: string | undefined;
}

/**
 * Muat konfigurasi auth. Mengembalikan daftar masalah alih-alih melempar,
 * agar env.ts bisa menggabungkannya dengan validasi lain.
 */
export function readAuthConfig(
  env: AppEnv,
  source: AuthEnvSource,
): { config: AuthConfig } | { problems: string[] } {
  const problems: string[] = [];

  const secret = (source['JWT_SECRET'] ?? '').trim();
  if (secret === '') {
    problems.push('JWT_SECRET wajib diisi');
  } else if (secret.length < MIN_SECRET_LENGTH) {
    problems.push(`JWT_SECRET minimal ${MIN_SECRET_LENGTH} karakter`);
  }

  if (problems.length > 0) return { problems };

  const isProd = env.NODE_ENV === 'production';

  return {
    config: {
      jwtSecret: secret,
      accessTokenTtlSeconds: int(source['ACCESS_TOKEN_TTL_SECONDS'], 900, 60, 3600),
      refreshTokenTtlSeconds: int(source['REFRESH_TOKEN_TTL_SECONDS'], 1_209_600, 3600, 31_536_000),
      cookieName: (source['REFRESH_COOKIE_NAME'] ?? 'royalnet_rt').trim(),
      cookieSecure: source['REFRESH_COOKIE_SECURE'] === 'true' ? true : isProd,
      cookieSameSite: isProd ? 'strict' : 'lax', // 'lax' agar cookie terkirim antar port localhost saat dev
      cookiePath: '/auth',
      maxFailedLogins: int(source['AUTH_MAX_FAILED_LOGINS'], 5, 1, 50),
      lockMinutes: int(source['AUTH_LOCK_MINUTES'], 15, 1, 1440),
    },
  };
}

function int(raw: string | undefined, fallback: number, min: number, max: number): number {
  const text = (raw ?? '').trim();
  if (text === '' || !/^\d+$/.test(text)) return fallback;
  const value = Number.parseInt(text, 10);
  if (value < min || value > max) return fallback;
  return value;
}
