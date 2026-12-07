/**
 * Minimal ambient typings for `express-async-handler` (the package does not
 * ship its own TypeScript definitions).
 */
declare module 'express-async-handler' {
  import type { NextFunction, Request, RequestHandler, Response } from 'express';

  type AsyncHandler = (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => Promise<unknown> | unknown;

  function expressAsyncHandler(fn: AsyncHandler): RequestHandler;

  export = expressAsyncHandler;
}
