/**
 * JSON logger dengan redaction otomatis.
 * ---------------------------------------------------------------------------
 * ATURAN (.clinerules §6/§7):
 *  - Log HANYA JSON satu baris.
 *  - Key yang mengandung password|secret|token|key|authorization|cookie
 *    otomatis disensor sebelum ditulis.
 *  - Sengaja TIDAK memakai dependency (pino) pada Fase 1 agar audit mudah.
 */
import type { LogLevel } from '../config/env.js';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  fatal: 60,
  error: 50,
  warn: 40,
  info: 30,
  debug: 20,
  trace: 10,
};

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key/i;

const REDACTED = '[REDACTED]';

export interface LogContext {
  readonly msg: string;
  readonly [key: string]: unknown;
}

export interface Logger {
  fatal(ctx: LogContext): void;
  error(ctx: LogContext): void;
  warn(ctx: LogContext): void;
  info(ctx: LogContext): void;
  debug(ctx: LogContext): void;
  trace(ctx: LogContext): void;
  /** Logger turunan yang selalu menyertakan field konteks (mis. request_id). */
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  readonly level: LogLevel;
  /** Tujuan tulis; dapat diganti saat test. Default: process.stdout. */
  readonly sink?: (line: string) => void;
}

/**
 * Sensor rekursif. Menangani objek bersarang & array dengan batas kedalaman
 * agar tidak terjadi loop pada struktur siklik.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }

  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactMessage(value.message),
      stack: value.stack,
    };
  }

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : redact(child, depth + 1);
  }
  return out;
}

/**
 * Pesan error sering memuat URL berkredensial (mis. error driver pg).
 * Sensor pola user:pass@ pada string bebas.
 */
export function redactMessage(message: string): string {
  return message.replace(/:\/\/([^:/@\s]+):([^@\s]+)@/g, '://$1:****@');
}

export function createLogger(options: LoggerOptions): Logger {
  const threshold = LEVEL_WEIGHT[options.level];
  const sink =
    options.sink ??
    ((line: string): void => {
      process.stdout.write(`${line}\n`);
    });

  function write(level: LogLevel, ctx: LogContext, bindings: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < threshold) return;

    const { msg, ...rest } = ctx;
    const payload = {
      ts: new Date().toISOString(),
      level,
      ...(redact(bindings) as Record<string, unknown>),
      msg: redactMessage(msg),
      ...(redact(rest) as Record<string, unknown>),
    };

    try {
      sink(JSON.stringify(payload));
    } catch {
      // Jangan pernah melempar dari logger; fallback minimal tanpa payload.
      sink(JSON.stringify({ ts: payload.ts, level, msg: '[unserializable log]' }));
    }
  }

  function build(bindings: Record<string, unknown>): Logger {
    return {
      fatal: (ctx) => write('fatal', ctx, bindings),
      error: (ctx) => write('error', ctx, bindings),
      warn: (ctx) => write('warn', ctx, bindings),
      info: (ctx) => write('info', ctx, bindings),
      debug: (ctx) => write('debug', ctx, bindings),
      trace: (ctx) => write('trace', ctx, bindings),
      child: (extra) => build({ ...bindings, ...extra }),
    };
  }

  return build({});
}
