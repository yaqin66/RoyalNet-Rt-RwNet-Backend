/**
 * Env loader — fail-fast, tidak pernah mencetak nilai secret.
 * ---------------------------------------------------------------------------
 * ATURAN (.clinerules §6):
 *  - Secret HANYA dibaca di sini; tidak pernah di-log.
 *  - Pesan error hanya menyebut NAMA variabel, bukan nilainya.
 */
import { AppError } from '../core/errors/AppError.js';
import { ERROR_CODES } from '../core/errors/errorCodes.js';
import { readAuthConfig } from '../modules/auth/config/authConfig.js';
// import dotenv from 'dotenv';
// import path from 'path';

// const envPath = path.resolve(process.cwd(), '.env');
// const result = dotenv.config({ path: envPath });

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export interface AppEnv {
  readonly NODE_ENV: NodeEnv;
  readonly PORT: number;
  readonly HOST: string;
  readonly BUSINESS_TIMEZONE: string;
  readonly LOG_LEVEL: LogLevel;
  /** Rahasia — jangan pernah dicetak/log. */
  readonly DATABASE_URL: string;
  readonly DB_POOL_MAX: number;
  readonly DB_CONNECTION_TIMEOUT_MS: number;
  /** Opsional di Fase 1 (BullMQ baru dipakai Fase 6). */
  readonly REDIS_URL: string | undefined;
  readonly QUEUE_PREFIX: string;
  /** Origin frontend yang diizinkan CORS (dipisah koma). */
  readonly CORS_ALLOWED_ORIGINS: readonly string[];
  /** Fase 2: konfigurasi auth (JWT, cookie, lockout). */
  readonly auth: import('../modules/auth/config/authConfig.js').AuthConfig;
  /**
   * Masa tenggang portal pelanggan (hari setelah jatuh tempo sebelum isolir).
   * Konstanta kebijakan — TIDAK disimpan di DDL (lihat catatan migrasi).
   */
  readonly PORTAL_GRACE_DAYS: number;
}

export interface EnvSource {
  readonly [key: string]: string | undefined;
}

const LOG_LEVELS: readonly LogLevel[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'];
const NODE_ENVS: readonly NodeEnv[] = ['development', 'test', 'production'];
const REQUIRED_KEYS = ['NODE_ENV', 'DATABASE_URL', 'BUSINESS_TIMEZONE'] as const;

export function loadEnv(source: EnvSource = process.env): AppEnv {
  const problems: string[] = [];

  for (const key of REQUIRED_KEYS) {
    const value = source[key];
    if (value === undefined || value.trim() === '') {
      problems.push(`${key} wajib diisi`);
    }
  }

  const nodeEnv = (source['NODE_ENV'] ?? '').trim();
  if (nodeEnv !== '' && !isOneOf(nodeEnv, NODE_ENVS)) {
    problems.push(`NODE_ENV harus salah satu: ${NODE_ENVS.join(' | ')}`);
  }

  const port = parseInteger(source['PORT'], 3000, 'PORT', problems, { min: 1, max: 65535 });
  const poolMax = parseInteger(source['DB_POOL_MAX'], 20, 'DB_POOL_MAX', problems, {
    min: 1,
    max: 20,
  });
  const connTimeout = parseInteger(
    source['DB_CONNECTION_TIMEOUT_MS'],
    5000,
    'DB_CONNECTION_TIMEOUT_MS',
    problems,
    { min: 100, max: 120000 },
  );

  const logLevel = (source['LOG_LEVEL'] ?? 'info').trim();
  if (!isOneOf(logLevel, LOG_LEVELS)) {
    problems.push(`LOG_LEVEL harus salah satu: ${LOG_LEVELS.join(' | ')}`);
  }

  const timezone = (source['BUSINESS_TIMEZONE'] ?? '').trim();
  if (timezone !== '' && !isValidTimezone(timezone)) {
    problems.push('BUSINESS_TIMEZONE bukan zona IANA yang valid (contoh: Asia/Jakarta)');
  }

  const portalGraceDays = parseInteger(
    source['PORTAL_GRACE_DAYS'],
    1,
    'PORTAL_GRACE_DAYS',
    problems,
    { min: 0, max: 30 },
  );

  const databaseUrl = (source['DATABASE_URL'] ?? '').trim();
  if (databaseUrl !== '' && !isPostgresUrl(databaseUrl)) {
    problems.push('DATABASE_URL harus berformat postgres://user:pass@host:port/db');
  }

  const redisUrl = (source['REDIS_URL'] ?? '').trim();

  const corsRaw = source['CORS_ALLOWED_ORIGINS'];
  const corsOrigins = (
    corsRaw === undefined || corsRaw.trim() === ''
      ? nodeEnv === 'development'
        ? 'http://localhost:5173,http://127.0.0.1:5173'
        : ''
      : corsRaw
  )
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o !== '');
  for (const origin of corsOrigins) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin) || origin.includes('*')) {
      problems.push(`CORS_ALLOWED_ORIGINS berisi origin tidak valid: ${origin}`);
    }
  }

  if (problems.length > 0) {
    throw new AppError(
      ERROR_CODES.ENV_INVALID,
      500,
      'Konfigurasi environment tidak valid',
      { problems },
    );
  }

  const baseEnv: Omit<AppEnv, 'auth' | 'PORTAL_GRACE_DAYS'> = {
    NODE_ENV: nodeEnv as NodeEnv,
    PORT: port,
    HOST: (source['HOST'] ?? '0.0.0.0').trim(),
    BUSINESS_TIMEZONE: timezone,
    LOG_LEVEL: logLevel as LogLevel,
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: poolMax,
    DB_CONNECTION_TIMEOUT_MS: connTimeout,
    REDIS_URL: redisUrl === '' ? undefined : redisUrl,
    QUEUE_PREFIX: (source['QUEUE_PREFIX'] ?? 'royalnet').trim(),
    CORS_ALLOWED_ORIGINS: Object.freeze(corsOrigins),
  };

  // Auth config (Fase 2) — digabung ke daftar masalah yang sama.
  const authResult = readAuthConfig(baseEnv as AppEnv, source);
  if ('problems' in authResult) {
    throw new AppError(
      ERROR_CODES.ENV_INVALID,
      500,
      'Konfigurasi environment tidak valid',
      { problems: authResult.problems },
    );
  }

  return Object.freeze({
    ...baseEnv,
    auth: authResult.config,
    PORTAL_GRACE_DAYS: portalGraceDays,
  });
}

/**
 * Representasi AMAN untuk log startup: nilai sensitif disensor.
 */
export function describeEnv(env: AppEnv): Record<string, string> {
  return {
    NODE_ENV: env.NODE_ENV,
    PORT: String(env.PORT),
    HOST: env.HOST,
    BUSINESS_TIMEZONE: env.BUSINESS_TIMEZONE,
    LOG_LEVEL: env.LOG_LEVEL,
    DATABASE_URL: redactUrl(env.DATABASE_URL),
    DB_POOL_MAX: String(env.DB_POOL_MAX),
    DB_CONNECTION_TIMEOUT_MS: String(env.DB_CONNECTION_TIMEOUT_MS),
    REDIS_URL: env.REDIS_URL ? redactUrl(env.REDIS_URL) : '<not set>',
    QUEUE_PREFIX: env.QUEUE_PREFIX,
    PORTAL_GRACE_DAYS: String(env.PORTAL_GRACE_DAYS),
  };
}

/** postgres://****:****@host:5432/db — kredensial tidak pernah utuh. */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.password !== '') url.password = '****';
    if (url.username !== '') url.username = '****';
    return url.toString();
  } catch {
    return '<unparseable-url>';
  }
}

// --- helpers ---------------------------------------------------------------

function isOneOf<T extends string>(value: string, allowed: readonly T[]): value is T {
  return (allowed as readonly string[]).includes(value);
}

function parseInteger(
  raw: string | undefined,
  fallback: number,
  name: string,
  problems: string[],
  bounds: { min: number; max: number },
): number {
  const text = (raw ?? '').trim();
  if (text === '') return fallback;
  if (!/^-?\d+$/.test(text)) {
    problems.push(`${name} harus bilangan bulat`);
    return fallback;
  }
  const value = Number.parseInt(text, 10);
  if (value < bounds.min || value > bounds.max) {
    problems.push(`${name} harus di antara ${bounds.min} dan ${bounds.max}`);
    return fallback;
  }
  return value;
}

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
      url.hostname !== '' &&
      url.pathname.replace(/^\//, '') !== ''
    );
  } catch {
    return false;
  }
}

function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
