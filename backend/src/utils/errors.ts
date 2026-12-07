/**
 * Application error with an HTTP status code.
 * Thrown inside controllers, caught by the global error handler.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export const BadRequest = (msg = 'Permintaan tidak valid', details?: unknown) =>
  new AppError(400, msg, details);

export const Unauthorized = (msg = 'Tidak terautentikasi') => new AppError(401, msg);

export const Forbidden = (msg = 'Akses ditolak') => new AppError(403, msg);

export const NotFound = (msg = 'Data tidak ditemukan') => new AppError(404, msg);

export const Conflict = (msg = 'Data sudah ada', details?: unknown) =>
  new AppError(409, msg, details);
