import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import type { ActivityListQuery } from '../validators';

/**
 * GET /api/activity — admin activity log for the "Log Aktivitas" menu.
 *
 * Own endpoint (previously served from /api/dashboard/activity) so the menu can
 * be tested through its own URL.
 *
 * Query params (all optional):
 *   action, entity, actor, search, from, to, limit (default 30, max 200), page
 */
export const listActivity = asyncHandler(async (req: Request, res: Response) => {
  const { action, entity, actor, search, from, to, limit, page } =
    req.query as unknown as ActivityListQuery;

  // `to` is inclusive: extend a bare date (YYYY-MM-DD) to the end of that day.
  const toDate = to ? new Date(to) : undefined;
  if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(to!)) {
    toDate.setHours(23, 59, 59, 999);
  }

  const where: Prisma.ActivityLogWhereInput = {
    ...(action ? { action: { equals: action, mode: 'insensitive' as const } } : {}),
    ...(entity ? { entity: { equals: entity, mode: 'insensitive' as const } } : {}),
    ...(actor ? { actor: { contains: actor, mode: 'insensitive' as const } } : {}),
    ...(from || toDate
      ? { createdAt: { ...(from ? { gte: new Date(from) } : {}), ...(toDate ? { lte: toDate } : {}) } }
      : {}),
    ...(search
      ? {
          OR: [
            { action: { contains: search, mode: 'insensitive' as const } },
            { entity: { contains: search, mode: 'insensitive' as const } },
            { actor: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [logs, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.activityLog.count({ where }),
  ]);

  res.json({
    success: true,
    data: logs,
    meta: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/**
 * Original /api/dashboard/activity handler, kept verbatim so the deprecated
 * alias keeps its old contract: the 30 most recent logs and no query validation.
 */
export const getActivity = asyncHandler(async (_req: Request, res: Response) => {
  const logs = await prisma.activityLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  res.json({ success: true, data: logs });
});
