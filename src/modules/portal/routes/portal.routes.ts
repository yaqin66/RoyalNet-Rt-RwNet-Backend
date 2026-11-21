/**
 * Portal pelanggan — guard auth khusus.
 * ---------------------------------------------------------------------------
 * Token pelanggan memakai JWT yang sama dengan staff, tetapi WAJIB:
 *   - `role === 'customer'`
 *   - memiliki permission semu `portal:self`
 * sehingga access token staff TIDAK bisa dipakai membuka endpoint portal
 * (dan sebaliknya, token pelanggan tidak punya permission staff mana pun).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { verifyJwt } from '../../auth/services/jwtService.js';
import { PORTAL_PERMISSION } from '../services/PortalService.js';

export interface PortalAuthContext {
  /** users.public_id milik pelanggan. */
  readonly publicId: string;
  readonly role: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    portalCustomer?: PortalAuthContext;
  }
}

export interface PortalGuardDeps {
  readonly jwtSecret: string;
  readonly now?: () => Date;
}

export function makeRequireCustomerAuth(deps: PortalGuardDeps) {
  return async function requireCustomerAuth(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
    }

    const token = header.slice('Bearer '.length).trim();
    if (token === '') {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
    }

    const payload = verifyJwt(
      token,
      deps.jwtSecret,
      Math.floor((deps.now?.() ?? new Date()).getTime() / 1000),
    );

    // Tolak token staff/agen: hanya token pelanggan yang boleh lewat.
    if (payload.role !== 'customer' || !payload.perms.includes(PORTAL_PERMISSION)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, 403, 'Endpoint ini khusus pelanggan');
    }

    request.portalCustomer = { publicId: payload.sub, role: payload.role };
  };
}

export function getPortalCustomer(request: FastifyRequest): PortalAuthContext {
  const customer = request.portalCustomer;
  if (customer === undefined) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
  }
  return customer;
}
