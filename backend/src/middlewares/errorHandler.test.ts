import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { BadRequest, Conflict, NotFound } from '../utils/errors';

/**
 * Tests for the middleware that turns thrown values into HTTP responses.
 *
 * Invariants:
 *   - a 5xx must never leak internals, and stack traces are only attached when
 *     `exposeErrorStack` allows it;
 *   - a unique-constraint violation must surface as a 409 the mobile app can
 *     translate, not a generic 500;
 *   - the handler must never call `next()` (it is the last in the chain).
 */

function mockRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response & {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}

function mockReq(overrides: Partial<Request> = {}) {
  return { method: 'GET', originalUrl: '/api/x', ...overrides } as unknown as Request;
}

const next = vi.fn() as unknown as NextFunction;

const { errorHandler, notFoundHandler } = await import('./errorHandler');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('notFoundHandler', () => {
  it('answers 404 with the method and original url', () => {
    const res = mockRes();
    notFoundHandler(mockReq({ method: 'POST', originalUrl: '/api/nope?x=1' }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Route POST /api/nope?x=1 tidak ditemukan',
    });
  });

  it('always reports success: false', () => {
    const res = mockRes();
    notFoundHandler(mockReq(), res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false });
  });
});

describe('errorHandler - AppError', () => {
  it('uses the status code and message carried by the error', () => {
    const res = mockRes();
    errorHandler(NotFound('Pelanggan tidak ada'), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Pelanggan tidak ada',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('includes details when the AppError carries them', () => {
    const res = mockRes();
    errorHandler(BadRequest('Validasi gagal', { field: 'name' }), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Validasi gagal',
      details: { field: 'name' },
    });
  });

  it('sets details to undefined when the AppError has none', () => {
    const res = mockRes();
    errorHandler(NotFound('hilang'), mockReq(), res, next);
    const body = res.json.mock.calls[0][0] as { details?: unknown };
    expect(body.details).toBeUndefined();
  });
});

describe('errorHandler - ZodError', () => {
  it('maps a Zod failure to 422 with flattened field errors', () => {
    const res = mockRes();
    const parsed = z.object({ name: z.string().min(3), age: z.number() }).safeParse({
      name: 'ab',
      age: 'x',
    });
    if (parsed.success) throw new Error('expected the schema to fail');

    errorHandler(parsed.error, mockReq(), res, next);

    expect(res.status).toHaveBeenCalledWith(422);
    const body = res.json.mock.calls[0][0] as {
      message: string;
      details: Record<string, unknown>;
    };
    expect(body.message).toBe('Validasi data gagal');
    expect(body.details).toHaveProperty('name');
    expect(body.details).toHaveProperty('age');
  });
});

describe('errorHandler - Prisma errors', () => {
  function prismaError(code: string, meta?: Record<string, unknown>) {
    return new Prisma.PrismaClientKnownRequestError('db error', {
      code,
      clientVersion: 'test',
      meta,
    });
  }

  it('maps P2002 to 409 naming the conflicting columns', () => {
    const res = mockRes();
    errorHandler(prismaError('P2002', { target: ['pppoeUsername'] }), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Data dengan pppoeUsername sudah digunakan',
    });
  });

  it('maps P2002 with a scalar target (not an array)', () => {
    const res = mockRes();
    errorHandler(prismaError('P2002', { target: 'email' }), mockReq(), res, next);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Data dengan email sudah digunakan',
    });
  });

  it('falls back to a generic label when P2002 has no target', () => {
    const res = mockRes();
    errorHandler(prismaError('P2002'), mockReq(), res, next);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Data dengan field unik sudah digunakan',
    });
  });

  it('maps P2025 to 404', () => {
    const res = mockRes();
    errorHandler(prismaError('P2025'), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Data tidak ditemukan' });
  });

  it('maps any other known code to 400 and echoes the code', () => {
    const res = mockRes();
    errorHandler(prismaError('P2003'), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Kesalahan database (P2003)',
    });
  });
});

describe('errorHandler - unknown errors', () => {
  it('defaults to 500 and surfaces a plain Error message', () => {
    const res = mockRes();
    errorHandler(new Error('koneksi gagal'), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(500);
    const body = res.json.mock.calls[0][0] as { message: string; stack?: string };
    expect(body.message).toBe('koneksi gagal');
    expect(body.stack).toBeUndefined();
  });

  it('handles a thrown non-Error value', () => {
    const res = mockRes();
    errorHandler('boom', mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Terjadi kesalahan pada server',
    });
  });

  it('handles null being thrown', () => {
    const res = mockRes();
    errorHandler(null, mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('answers 4xx without calling next for a Conflict', () => {
    const res = mockRes();
    errorHandler(Conflict('sudah ada'), mockReq(), res, next);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(next).not.toHaveBeenCalled();
  });
});
