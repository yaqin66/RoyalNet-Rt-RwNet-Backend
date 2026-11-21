import type { ErrorCode } from './errorCodes.js';

/**
 * Satu-satunya error yang boleh dilempar di service boundary (.clinerules §7).
 * - `code`  : string stabil untuk klien API (lihat errorCodes.ts).
 * - `httpStatus` : status yang dipetakan controller.
 * - `details` : payload tambahan (TIDAK boleh berisi secret).
 */
export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly httpStatus: number;
  public readonly details: Record<string, unknown> | undefined;
  public readonly isOperational = true;

  constructor(
    code: ErrorCode,
    httpStatus: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
    Error.captureStackTrace?.(this, AppError);
  }

  /** Bentuk aman untuk response HTTP. */
  toJSON(): {
    error: { code: ErrorCode; message: string; details?: Record<string, unknown> };
  } {
    return this.details === undefined
      ? { error: { code: this.code, message: this.message } }
      : { error: { code: this.code, message: this.message, details: this.details } };
  }
}

/** True bila error adalah AppError (aman diteruskan ke klien). */
export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
