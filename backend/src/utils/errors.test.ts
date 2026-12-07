import { describe, expect, it } from 'vitest';
import { AppError, BadRequest, Conflict, Forbidden, NotFound, Unauthorized } from './errors';

/**
 * The error factories are the vocabulary controllers use to produce HTTP
 * responses. A wrong status code here silently changes the API contract (a
 * missing record returning 500 instead of 404 breaks the mobile client), so
 * each factory is pinned to its documented status.
 */

describe('AppError', () => {
  it('carries the status code and message', () => {
    const err = new AppError(418, 'saya teko');
    expect(err.statusCode).toBe(418);
    expect(err.message).toBe('saya teko');
    expect(err.name).toBe('AppError');
  });

  it('is an instance of Error so generic handlers still catch it', () => {
    expect(new AppError(400, 'x')).toBeInstanceOf(Error);
  });

  it('keeps optional details when provided', () => {
    const details = { field: 'email' };
    expect(new AppError(400, 'x', details).details).toBe(details);
  });

  it('leaves details undefined when omitted', () => {
    expect(new AppError(400, 'x').details).toBeUndefined();
  });

  it('captures a stack trace pointing at the throw site', () => {
    const err = new AppError(500, 'boom');
    expect(err.stack).toBeTruthy();
    expect(err.stack).toContain('errors.test.ts');
  });
});

describe('error factories', () => {
  it.each([
    ['BadRequest', BadRequest, 400],
    ['Unauthorized', Unauthorized, 401],
    ['Forbidden', Forbidden, 403],
    ['NotFound', NotFound, 404],
    ['Conflict', Conflict, 409],
  ] as const)('%s produces an AppError with status %i', (_name, factory, status) => {
    const err = factory('pesan');
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(status);
    expect(err.message).toBe('pesan');
  });

  it('gives BadRequest a default message when called with no arguments', () => {
    expect(BadRequest().message).toBe('Permintaan tidak valid');
  });

  it('gives Unauthorized a default message when called with no arguments', () => {
    expect(Unauthorized().message).toBe('Tidak terautentikasi');
  });

  it('gives Forbidden a default message when called with no arguments', () => {
    expect(Forbidden().message).toBe('Akses ditolak');
  });

  it('gives NotFound a default message when called with no arguments', () => {
    expect(NotFound().message).toBe('Data tidak ditemukan');
  });

  it('gives Conflict a default message when called with no arguments', () => {
    expect(Conflict().message).toBe('Data sudah ada');
  });

  it('passes details through on BadRequest and Conflict only', () => {
    expect(BadRequest('x', { a: 1 }).details).toEqual({ a: 1 });
    expect(Conflict('x', { b: 2 }).details).toEqual({ b: 2 });
    expect(Unauthorized('x').details).toBeUndefined();
    expect(Forbidden('x').details).toBeUndefined();
    expect(NotFound('x').details).toBeUndefined();
  });
});
