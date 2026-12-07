import type { NextFunction, Request, Response } from 'express';
import { verifyToken, type AdminJwtPayload } from '../utils/jwt';
import { Forbidden, Unauthorized } from '../utils/errors';
import { prisma } from '../config/prisma';
import type { AdminRole } from '@prisma/client';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: AdminJwtPayload;
      customer?: { id: string; pppoeUsername: string };
    }
  }
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

/** Require a valid admin JWT (dashboard). */
export function requireAdmin(...roles: AdminRole[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearer(req);
      if (!token) throw Unauthorized('Token tidak ditemukan');

      const payload = verifyToken(token);
      if (payload.type !== 'admin') throw Unauthorized('Token bukan untuk dashboard admin');

      if (roles.length > 0 && !roles.includes(payload.role)) {
        throw Forbidden('Role Anda tidak memiliki akses ke resource ini');
      }

      // Re-check the account on every request. Without this, an admin whose
      // account was disabled keeps full access until the 12h token expires —
      // the JWT itself carries no revocation signal.
      const user = await prisma.adminUser.findUnique({
        where: { id: payload.sub },
        select: { isActive: true, role: true, email: true, name: true },
      });
      if (!user || !user.isActive) {
        throw Unauthorized('Akun Anda sudah dinonaktifkan. Silakan login ulang.');
      }

      // The role may have changed since the token was issued; trust the DB.
      if (roles.length > 0 && !roles.includes(user.role)) {
        throw Forbidden('Role Anda tidak memiliki akses ke resource ini');
      }

      req.admin = { ...payload, role: user.role, email: user.email, name: user.name };
      next();
    } catch (err) {
      if (err instanceof Error && !('statusCode' in err)) {
        next(Unauthorized('Token tidak valid atau sudah kadaluarsa'));
      } else {
        next(err);
      }
    }
  };
}

/** Require a valid customer JWT (client portal). */
export function requireClient(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractBearer(req);
    if (!token) throw Unauthorized('Token tidak ditemukan');

    const payload = verifyToken(token);
    if (payload.type !== 'client') throw Unauthorized('Token bukan untuk portal pelanggan');

    req.customer = { id: payload.sub, pppoeUsername: payload.pppoeUsername };
    next();
  } catch (err) {
    if (err instanceof Error && !('statusCode' in err)) {
      next(Unauthorized('Token tidak valid atau sudah kadaluarsa'));
    } else {
      next(err);
    }
  }
}
