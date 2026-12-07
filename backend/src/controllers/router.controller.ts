import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { encryptSecret } from '../utils/crypto';
import { NotFound } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import { pingRouter, listPppProfilesDetailed } from '../services/mikrotik.service';
import type { RouterInput } from '../validators';

const SAFE_SELECT = {
  id: true,
  name: true,
  ipAddress: true,
  apiUsername: true,
  apiPort: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** GET /api/routers */
export const listRouters = asyncHandler(async (_req: Request, res: Response) => {
  const routers = await prisma.mikrotikRouter.findMany({
    select: { ...SAFE_SELECT, _count: { select: { customers: true } } },
    orderBy: { createdAt: 'asc' },
  });
  res.json({ success: true, data: routers });
});

/** GET /api/routers/:id */
export const getRouter = asyncHandler(async (req: Request, res: Response) => {
  const router = await prisma.mikrotikRouter.findUnique({
    where: { id: req.params.id },
    select: SAFE_SELECT,
  });
  if (!router) throw NotFound('Router tidak ditemukan');
  res.json({ success: true, data: router });
});

/** POST /api/routers */
export const createRouter = asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as RouterInput;
  const router = await prisma.mikrotikRouter.create({
    data: {
      name: body.name,
      ipAddress: body.ipAddress,
      apiUsername: body.apiUsername,
      apiPassword: encryptSecret(body.apiPassword),
      apiPort: body.apiPort,
      isActive: body.isActive,
    },
    select: SAFE_SELECT,
  });

  await logActivity({
    actor: req.admin!.email,
    action: 'CREATE_ROUTER',
    entity: 'MikrotikRouter',
    entityId: router.id,
  });

  res.status(201).json({ success: true, data: router });
});

/** PUT /api/routers/:id */
export const updateRouter = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.mikrotikRouter.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('Router tidak ditemukan');

  const body = req.body as Partial<RouterInput>;
  const router = await prisma.mikrotikRouter.update({
    where: { id: req.params.id },
    data: {
      name: body.name,
      ipAddress: body.ipAddress,
      apiUsername: body.apiUsername,
      apiPort: body.apiPort,
      isActive: body.isActive,
      // only re-encrypt when a new password is supplied
      ...(body.apiPassword ? { apiPassword: encryptSecret(body.apiPassword) } : {}),
    },
    select: SAFE_SELECT,
  });

  await logActivity({
    actor: req.admin!.email,
    action: 'UPDATE_ROUTER',
    entity: 'MikrotikRouter',
    entityId: router.id,
  });

  res.json({ success: true, data: router });
});

/** DELETE /api/routers/:id */
export const deleteRouter = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.mikrotikRouter.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { customers: true } } },
  });
  if (!existing) throw NotFound('Router tidak ditemukan');

  if (existing._count.customers > 0) {
    const router = await prisma.mikrotikRouter.update({
      where: { id: req.params.id },
      data: { isActive: false },
      select: SAFE_SELECT,
    });
    await logActivity({
      actor: req.admin!.email,
      action: 'DEACTIVATE_ROUTER',
      entity: 'MikrotikRouter',
      entityId: router.id,
    });
    res.json({ success: true, data: router, message: 'Router dinonaktifkan karena masih dipakai pelanggan' });
    return;
  }

  await prisma.mikrotikRouter.delete({ where: { id: req.params.id } });
  await logActivity({
    actor: req.admin!.email,
    action: 'DELETE_ROUTER',
    entity: 'MikrotikRouter',
    entityId: req.params.id,
  });
  res.json({ success: true, message: 'Router dihapus' });
});

/** GET /api/routers/:id/ppp-profiles — live list of PPP > Profiles. */
export const listRouterPppProfiles = asyncHandler(async (req: Request, res: Response) => {
  const router = await prisma.mikrotikRouter.findUnique({
    where: { id: req.params.id },
    select: SAFE_SELECT,
  });
  if (!router) throw NotFound('Router tidak ditemukan');

  const profiles = await listPppProfilesDetailed(req.params.id);
  res.json({ success: true, data: { routerId: router.id, routerName: router.name, profiles } });
});

/** GET /api/routers/:id/ping — connectivity probe */
export const testRouter = asyncHandler(async (req: Request, res: Response) => {
  const result = await pingRouter(req.params.id);
  res.json({ success: true, data: result });
});
