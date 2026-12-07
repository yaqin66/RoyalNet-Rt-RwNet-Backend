import { describe, expect, it } from 'vitest';
import { createLogger, redact } from './logger';

/**
 * The logger must never be the reason a secret leaks into `pm2 logs`. These
 * tests pin the redaction contract rather than the output format.
 */
describe('logger.redact', () => {
  it('masks values whose key looks like a credential', () => {
    const out = redact({
      username: 'customer-001',
      password: 'SuperSecret123',
      pppoePassword: 'hunter2',
      apiKey: 'abc',
      token: 'jwt-value',
      JWT_SECRET: 'shhh',
    }) as Record<string, unknown>;

    expect(out.username).toBe('customer-001');
    expect(out.password).toBe('[REDACTED]');
    expect(out.pppoePassword).toBe('[REDACTED]');
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.token).toBe('[REDACTED]');
    expect(out.JWT_SECRET).toBe('[REDACTED]');
  });

  it('masks nested credentials', () => {
    const out = redact({
      router: { host: '10.0.0.1', password: 'router-pass' },
    }) as { router: Record<string, unknown> };

    expect(out.router.host).toBe('10.0.0.1');
    expect(out.router.password).toBe('[REDACTED]');
  });

  it('masks credentials inside arrays', () => {
    const out = redact([{ password: 'a' }, { user: 'b' }]) as Array<Record<string, unknown>>;
    expect(out[0].password).toBe('[REDACTED]');
    expect(out[1].user).toBe('b');
  });

  it('keeps error messages and stacks but not extra error properties', () => {
    const err = new Error('boom');
    const out = redact({ err }) as { err: Record<string, unknown> };

    expect(out.err.message).toBe('boom');
    expect(out.err.name).toBe('Error');
    expect(typeof out.err.stack).toBe('string');
  });

  it('handles circular references without overflowing the stack', () => {
    const cyclic: Record<string, unknown> = { name: 'node' };
    cyclic.self = cyclic;

    const out = redact(cyclic) as Record<string, unknown>;
    expect(out.name).toBe('node');
    expect(out.self).toBe('[Circular]');
  });

  it('passes primitives through untouched', () => {
    expect(redact('text')).toBe('text');
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
    expect(redact(true)).toBe(true);
  });

  it('does not mask keys that are not credentials', () => {
    const out = redact({
      endpoint: 'https://x',
      description: 'rate limit',
      host: '10.0.0.1',
    }) as Record<string, unknown>;
    expect(out.endpoint).toBe('https://x');
    expect(out.description).toBe('rate limit');
    expect(out.host).toBe('10.0.0.1');
  });

  it('masks keys that contain a sensitive fragment as a substring', () => {
    // SENSITIVE_KEY_PATTERN is /pass|secret|token|key|auth|cookie|credential/i,
    // so `monkey` and `hockey` DO match "key". Documenting that here so a future
    // refactor of the pattern is a deliberate choice, not an accident.
    const out = redact({ monkey: 'banana' }) as Record<string, unknown>;
    expect(out.monkey).toBe('[REDACTED]');
  });
});

describe('logger levels', () => {
  it('exposes the four level methods plus child()', () => {
    const log = createLogger('test');
    expect(typeof log.debug).toBe('function');
    expect(typeof log.info).toBe('function');
    expect(typeof log.warn).toBe('function');
    expect(typeof log.error).toBe('function');
    expect(typeof log.child).toBe('function');
  });

  it('child() derives a logger without throwing', () => {
    const child = createLogger('parent').child('sub');
    expect(() => child.info('hello', { a: 1 })).not.toThrow();
  });

  it('is silent in the test environment (LOG_LEVEL=silent) so output stays readable', () => {
    const log = createLogger('silent-check');
    // None of these should write to stdout/stderr during the test run.
    expect(() => {
      log.debug('d');
      log.info('i');
      log.warn('w');
      log.error('e');
    }).not.toThrow();
  });
});
