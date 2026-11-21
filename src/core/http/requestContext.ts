/**
 * Request context: request_id untuk korelasi log.
 * ---------------------------------------------------------------------------
 * - Ambil dari header `x-request-id` bila formatnya aman (<= 64 char),
 *   selain itu buat UUID baru.
 * - request_id dikembalikan di response header agar klien bisa melapor.
 */
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'x-request-id';
const MAX_REQUEST_ID_LENGTH = 64;
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]+$/;

export function resolveRequestId(incoming: string | string[] | undefined): string {
  const raw = Array.isArray(incoming) ? incoming[0] : incoming;
  if (typeof raw !== 'string') return randomUUID();

  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_REQUEST_ID_LENGTH) return randomUUID();
  if (!SAFE_REQUEST_ID.test(trimmed)) return randomUUID();

  return trimmed;
}
