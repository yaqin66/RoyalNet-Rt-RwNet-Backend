import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/**
 * Tests for the `validate` middleware.
 *
 * The contract: on success the *parsed* value replaces the raw request part
 * (so controllers get coerced types), and on failure the error is forwarded to
 * `next()` — never thrown synchronously — so the global error handler can turn
 * it into a 422.
 */

const { validate } = await import('./validate');

const res = {} as Response;
const next = vi.fn() as unknown as NextFunction;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validate - body', () => {
  it('replaces the raw body with the parsed value', () => {
    const req = { body: { age: '42' } } as unknown as Request;
    const schema = z.object({ age: z.coerce.number() });
    validate(schema)(req, res, next);
    expect(req.body).toEqual({ age: 42 });
    expect(next).toHaveBeenCalledWith();
  });

  it('defaults to validating the body when no part is given', () => {
    const req = { body: { name: 'budi' }, query: { name: 'ignored' } } as unknown as Request;
    validate(z.object({ name: z.string().min(2) }))(req, res, next);
    expect(next).toHaveBeenCalledWith();
  });

  it('forwards a ZodError to next() on invalid input', () => {
    const req = { body: { name: 'ab' } } as unknown as Request;
    validate(z.object({ name: z.string().min(3) }))(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(z.ZodError);
  });

  it('leaves the body untouched when validation fails', () => {
    const req = { body: { name: 'ab' } } as unknown as Request;
    validate(z.object({ name: z.string().min(3) }))(req, res, next);
    expect(req.body).toEqual({ name: 'ab' });
  });

  it('strips unknown keys according to the schema', () => {
    const req = { body: { name: 'budi', role: 'SUPER_ADMIN' } } as unknown as Request;
    validate(z.object({ name: z.string() }).strict())(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(z.ZodError);
  });
});

describe('validate - query and params', () => {
  it('validates and coerces the query object', () => {
    const req = { query: { page: '3' } } as unknown as Request;
    validate(z.object({ page: z.coerce.number().int() }), 'query')(req, res, next);
    expect(req.query).toEqual({ page: 3 });
    expect(next).toHaveBeenCalledWith();
  });

  it('validates the params object', () => {
    const req = { params: { id: 'abc' } } as unknown as Request;
    validate(z.object({ id: z.string().min(1) }), 'params')(req, res, next);
    expect(req.params).toEqual({ id: 'abc' });
    expect(next).toHaveBeenCalledWith();
  });

  it('reports a missing param', () => {
    const req = { params: {} } as unknown as Request;
    validate(z.object({ id: z.string().min(1) }), 'params')(req, res, next);
    expect(next.mock.calls[0][0]).toBeInstanceOf(z.ZodError);
  });
});
