import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { AppError } from '../utils/errors';
import { exposeErrorStack } from '../config/env';
import { createLogger } from '../utils/logger';

const log = createLogger('error');

interface ErrorBody {
  success: false;
  message: string;
  details?: unknown;
  stack?: string;
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl} tidak ditemukan`,
  });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  let statusCode = 500;
  const body: ErrorBody = { success: false, message: 'Terjadi kesalahan pada server' };

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    body.message = err.message;
    body.details = err.details;
  } else if (err instanceof ZodError) {
    statusCode = 422;
    body.message = 'Validasi data gagal';
    body.details = err.flatten().fieldErrors;
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      statusCode = 409;
      const target = (err.meta?.target as string[] | string | undefined) ?? 'field unik';
      body.message = `Data dengan ${Array.isArray(target) ? target.join(', ') : target} sudah digunakan`;
    } else if (err.code === 'P2025') {
      statusCode = 404;
      body.message = 'Data tidak ditemukan';
    } else {
      statusCode = 400;
      body.message = `Kesalahan database (${err.code})`;
    }
  } else if (err instanceof Error) {
    body.message = err.message;
  }

  if (exposeErrorStack && err instanceof Error) {
    body.stack = err.stack;
  }

  if (statusCode >= 500) {
    log.error(err instanceof Error ? err.message : 'Unknown server error', {
      statusCode,
      method: _req.method,
      path: _req.originalUrl,
      stack: err instanceof Error ? err.stack : undefined,
    });
  }

  res.status(statusCode).json(body);
}
