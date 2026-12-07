import { env } from '../config/env';

/**
 * Minimal structured logger.
 *
 * Why not `console.log` directly:
 *  - Every line carries a level, an ISO timestamp and an optional scope, so
 *    `pm2 logs` output can be filtered and grepped (`| Select-String 'level=error'`).
 *  - Levels are ordered and gated by `LOG_LEVEL`, so verbose debug tracing can be
 *    switched on for one run without touching the source. `LOG_LEVEL=silent`
 *    silences everything, which keeps the Vitest output readable.
 *  - Secrets must never reach the log. Callers pass already-masked values
 *    (`maskSecret` from `utils/crypto`) — this module does not redact for you,
 *    but the `redact()` helper covers the common key names defensively.
 *
 * Output goes to stdout for `info`/`debug` and to stderr for `warn`/`error`, so
 * a log collector can split normal traffic from incidents.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_ORDER: Record<Exclude<LogLevel, 'silent'>, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Keys whose values are masked wherever they appear in a log context object. */
const SENSITIVE_KEY_PATTERN = /pass|secret|token|key|auth|cookie|credential/i;

function resolveLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? '').toLowerCase().trim();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' || raw === 'silent') {
    return raw;
  }
  // Default: everything in production, verbose in development, quiet in tests.
  if (env.NODE_ENV === 'production') return 'info';
  if (env.NODE_ENV === 'test') return 'silent';
  return 'debug';
}

const activeLevel = resolveLevel();
const activeWeight = activeLevel === 'silent' ? Number.POSITIVE_INFINITY : LEVEL_ORDER[activeLevel];

function isEnabled(level: Exclude<LogLevel, 'silent'>): boolean {
  return LEVEL_ORDER[level] >= activeWeight;
}

/**
 * Recursively mask values whose key looks like a credential. Keeps the shape of
 * the object so log parsing still works, but never emits the raw secret.
 */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return '[Circular]';
  seen.add(value as object);

  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, seen));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redact(v, seen);
  }
  return out;
}

function serializeContext(context: Record<string, unknown>): string {
  const safe = redact(context) as Record<string, unknown>;
  const pairs = Object.entries(safe)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return pairs.length > 0 ? ` ${pairs.join(' ')}` : '';
}

function emit(
  level: Exclude<LogLevel, 'silent'>,
  scope: string,
  message: string,
  context: Record<string, unknown>,
): void {
  if (!isEnabled(level)) return;

  const line = `${new Date().toISOString()} level=${level} scope=${scope} msg="${message}"${serializeContext(context)}`;

  if (level === 'warn' || level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export interface Logger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
  /** Derive a child logger that prefixes the scope, e.g. `mikrotik:queue`. */
  child(subScope: string): Logger;
}

export function createLogger(scope = 'app'): Logger {
  return {
    debug: (message, context = {}) => emit('debug', scope, message, context),
    info: (message, context = {}) => emit('info', scope, message, context),
    warn: (message, context = {}) => emit('warn', scope, message, context),
    error: (message, context = {}) => emit('error', scope, message, context),
    child: (subScope) => createLogger(`${scope}:${subScope}`),
  };
}

/** Application-wide logger. Use `createLogger('area')` for a scoped one. */
export const logger = createLogger();

/** Exposed for tests that need to assert on the resolved level. */
export const currentLogLevel: LogLevel = activeLevel;
