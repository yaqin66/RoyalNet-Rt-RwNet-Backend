import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';

type RequestPart = 'body' | 'query' | 'params';

/**
 * Validate & COERCE a request part with a Zod schema.
 * On success, the parsed (typed) value replaces the original so controllers
 * receive strongly typed data.
 */
export function validate(schema: ZodTypeAny, part: RequestPart = 'body') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parsed = schema.parse((req as any)[part]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (req as any)[part] = parsed;
      next();
    } catch (err) {
      next(err);
    }
  };
}
