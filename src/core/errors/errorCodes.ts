/**
 * Kode error STABIL (string). Jangan diubah nilainya — dipakai klien API
 * dan test. Tambah baru boleh; ubah/hapus tidak.
 *
 * Format: E_<DOMAIN>_<KONDISI>
 */
export const ERROR_CODES = {
  // --- infrastruktur --------------------------------------------------------
  INTERNAL: 'E_INTERNAL',
  ENV_INVALID: 'E_ENV_INVALID',
  NOT_FOUND: 'E_NOT_FOUND',
  VALIDATION_FAILED: 'E_VALIDATION_FAILED',
  UNAUTHORIZED: 'E_UNAUTHORIZED',
  FORBIDDEN: 'E_FORBIDDEN',
  CONFLICT: 'E_CONFLICT',
  SERVICE_UNAVAILABLE: 'E_SERVICE_UNAVAILABLE',

  // --- pembayaran -----------------------------------------------------------
  INVALID_SIGNATURE: 'E_PAYMENT_INVALID_SIGNATURE',
  UNSUPPORTED_PROVIDER: 'E_PAYMENT_UNSUPPORTED_PROVIDER',
  WALLET_NOT_FOUND: 'E_PAYMENT_WALLET_NOT_FOUND',

  // --- database -------------------------------------------------------------
  DB_UNAVAILABLE: 'E_DB_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
