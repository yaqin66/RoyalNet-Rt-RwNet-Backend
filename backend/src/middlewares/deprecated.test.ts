import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { deprecated } from './deprecated';

/** Minimal `res` double that records the headers a middleware sets. */
function makeRes() {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: vi.fn((name: string, value: string) => {
      headers[name.toLowerCase()] = value;
      return res;
    }),
  } as unknown as Response;
  return { res, headers };
}

describe('deprecated middleware', () => {
  it('calls next so the endpoint keeps working', () => {
    const { res } = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    deprecated('/api/jobs')({} as Request, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it('marks the response as deprecated', () => {
    const { res, headers } = makeRes();

    deprecated('/api/jobs')({} as Request, res, vi.fn() as unknown as NextFunction);

    expect(headers.deprecation).toBe('true');
  });

  it('advertises the successor URL as a Link header', () => {
    const { res, headers } = makeRes();

    deprecated('/api/jobs')({} as Request, res, vi.fn() as unknown as NextFunction);

    expect(headers.link).toBe('</api/jobs>; rel="successor-version"');
  });

  it('explains the move in the Warning header', () => {
    const { res, headers } = makeRes();

    deprecated('/api/jobs')({} as Request, res, vi.fn() as unknown as NextFunction);

    expect(headers.warning).toContain('/api/jobs');
    expect(headers.warning).toContain('299');
  });

  it('reflects whichever successor path it was constructed with', () => {
    const { res, headers } = makeRes();

    deprecated('/api/v2/transactions')({} as Request, res, vi.fn() as unknown as NextFunction);

    expect(headers.link).toBe('</api/v2/transactions>; rel="successor-version"');
    expect(headers.warning).toContain('/api/v2/transactions');
    expect(headers.deprecation).toBe('true');
  });
});
