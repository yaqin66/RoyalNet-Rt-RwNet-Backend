import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { hashPassword } from '../utils/password';
import { Conflict } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import type { AdminListQuery } from '../validators';

const adminSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  createdAt: true,
} as const;

/**
 * GET /api/admins — list admin users for the "Manajemen Admin" menu.
 *
 * Own endpoint (previously served from /api/auth/admins) so the menu can be
 * tested through its own URL. Requires SUPER_ADMIN.
 *
 * Query params (all optional): role, isActive, search, limit (default 100), page
 */
export const listAdmins = asyncHandler(async (req: Request, res: Response) => {
  const { role, isActive, search, limit, page } = req.query as unknown as AdminListQuery;

  const where: Prisma.AdminUserWhereInput = {
    ...(role ? { role } : {}),
    ...(isActive === undefined ? {} : { isActive }),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [users, total] = await Promise.all([
    prisma.adminUser.findMany({
      where,
      select: adminSelect,
      orderBy: { createdAt: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.adminUser.count({ where }),
  ]);

  res.json({
    success: true,
    data: users,
    meta: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/**
 * Original /api/auth/admins handler, kept verbatim so the deprecated alias keeps
 * its old contract: every admin, oldest first, and no query validation.
 */
export const listAdminsLegacy = asyncHandler(async (_req: Request, res: Response) => {
  const users = await prisma.adminUser.findMany({
    select: adminSelect,
    orderBy: { createdAt: 'asc' },
  });
  res.json({ success: true, data: users });
});

/** POST /api/admins — create an admin user. Requires SUPER_ADMIN. */
export const createAdmin = asyncHandler(async (req: Request, res: Response) => {
  const { name, email, password, role } = req.body;

  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (existing) throw Conflict('Email sudah terdaftar');

  const user = await prisma.adminUser.create({
    data: { name, email, password: await hashPassword(password), role },
    select: adminSelect,
  });

  await logActivity({
    actor: req.admin!.email,
    action: 'CREATE_ADMIN',
    entity: 'AdminUser',
    entityId: user.id,
  });

  res.status(201).json({ success: true, data: user });
});
