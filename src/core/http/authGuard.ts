/**
 * Auth guard & RBAC.
 * ---------------------------------------------------------------------------
 * - `requireAuth`: memverifikasi Bearer access token -> menempel `authUser`
 *   ke request. Tidak menyentuh DB (JWT self-contained) demi latensi.
 * - `requirePermission`: menolak 403 bila permission tidak dimiliki.
 * - Wildcard `*` (role owner) memberi semua permission.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AppError } from '../errors/AppError.js';
import { ERROR_CODES } from '../errors/errorCodes.js';
import { verifyJwt, type JwtPayload } from '../../modules/auth/services/jwtService.js';

export interface AuthContext {
  readonly publicId: string;
  readonly role: string;
  readonly permissions: readonly string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthContext;
  }
}

export interface AuthGuardDeps {
  readonly jwtSecret: string;
  readonly now?: () => Date;
}

export function makeRequireAuth(deps: AuthGuardDeps) {
  return async function requireAuth(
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

    const payload: JwtPayload = verifyJwt(
      token,
      deps.jwtSecret,
      Math.floor((deps.now?.() ?? new Date()).getTime() / 1000),
    );

    request.authUser = {
      publicId: payload.sub,
      role: payload.role,
      permissions: payload.perms,
    };
  };
}

/** True bila `permissions` memuat `needed` atau wildcard `*`. */
export function hasPermission(
  permissions: readonly string[],
  needed: string,
): boolean {
  return permissions.includes('*') || permissions.includes(needed);
}

/**
 * Guard permission. Mengembalikan preHandler Fastify.
 * Pemakaian: { preHandler: [requireAuth, requirePermission('customer:read')] }
 */
export function requirePermission(needed: string) {
  return async function permissionGuard(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const user = request.authUser;
    if (user === undefined) {
      // requireAuth harus dipasang lebih dulu; ini kesalahan konfigurasi route.
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
    }
    if (!hasPermission(user.permissions, needed)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, 403, 'Anda tidak memiliki akses');
    }
  };
}

/** Ambil konteks auth yang sudah divalidasi (helper untuk controller). */
export function getAuthUser(request: FastifyRequest): AuthContext {
  const user = request.authUser;
  if (user === undefined) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
  }
  return user;
}
