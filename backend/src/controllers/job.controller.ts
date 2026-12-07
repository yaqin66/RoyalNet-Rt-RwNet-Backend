import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import type { JobListQuery } from '../validators';

/**
 * GET /api/jobs — MikroTik job queue for the "Antrean Router" menu.
 *
 * Kept independent from /api/dashboard on purpose: every sidebar menu owns its
 * own endpoint so it can be exercised (and tested) in isolation.
 *
 * Query params (all optional):
 *   status, jobType, customerId, routerId, limit (default 50, max 200), page
 */
export const listJobs = asyncHandler(async (req: Request, res: Response) => {
  const { status, jobType, customerId, routerId, limit, page } =
    req.query as unknown as JobListQuery;

  const where: Prisma.MikrotikJobWhereInput = {
    ...(status ? { status } : {}),
    ...(jobType ? { jobType } : {}),
    ...(customerId ? { customerId } : {}),
    ...(routerId ? { routerId } : {}),
  };

  const [jobs, total] = await Promise.all([
    prisma.mikrotikJob.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.mikrotikJob.count({ where }),
  ]);

  res.json({
    success: true,
    data: jobs,
    meta: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/**
 * Original /api/dashboard/jobs handler, kept verbatim so the deprecated alias
 * `/api/dashboard/jobs` keeps its old contract: the 50 most recent jobs and no
 * query validation. Deliberately does NOT read req.query — the old endpoint
 * ignored params, so a stray `?limit=` must not turn into a 422.
 */
export const getMikrotikJobs = asyncHandler(async (_req: Request, res: Response) => {
  const jobs = await prisma.mikrotikJob.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ success: true, data: jobs });
});

/**
 * `/api/jobs/latest` — same payload shape as the menu endpoint (incl. `meta`)
 * without reading req.query. Used by the deprecated /api/dashboard/jobs alias.
 */
export const listJobsLegacy = asyncHandler(async (_req: Request, res: Response) => {
  const limit = 50;

  const [jobs, total] = await Promise.all([
    prisma.mikrotikJob.findMany({ orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.mikrotikJob.count(),
  ]);

  res.json({
    success: true,
    data: jobs,
    meta: { total, page: 1, limit, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});
