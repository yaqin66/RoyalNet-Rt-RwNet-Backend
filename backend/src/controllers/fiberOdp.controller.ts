import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { NotFound, BadRequest } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import type { FiberOdpInput } from '../validators';

/**
 * GET /api/fiber-odps
 * List every manually placed Optical Distribution Point.
 * `_count.customers` tells the map how many clients are attached to each ODP.
 */
export const listFiberOdps = asyncHandler(async (_req: Request, res: Response) => {
  const odps = await prisma.fiberOdp.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { customers: true } } },
  });
  res.json({ success: true, data: odps });
});

/** GET /api/fiber-odps/:id — a single ODP */
export const getFiberOdp = asyncHandler(async (req: Request, res: Response) => {
  const odp = await prisma.fiberOdp.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { customers: true } } },
  });
  if (!odp) throw NotFound('ODP tidak ditemukan');
  res.json({ success: true, data: odp });
});

/** POST /api/fiber-odps — place a new ODP at a map coordinate */
export const createFiberOdp = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as FiberOdpInput;

  const duplicate = await prisma.fiberOdp.findUnique({ where: { name: input.name } });
  if (duplicate) throw BadRequest(`ODP dengan nama "${input.name}" sudah ada`);

  const odp = await prisma.fiberOdp.create({
    data: {
      name: input.name,
      lat: input.lat,
      lng: input.lng,
      capacity: input.capacity ?? null,
      notes: input.notes ?? null,
    },
    include: { _count: { select: { customers: true } } },
  });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'CREATE_FIBER_ODP',
    entity: 'FiberOdp',
    entityId: odp.id,
    detail: { name: odp.name, lat: odp.lat, lng: odp.lng },
  });

  res.status(201).json({ success: true, data: odp });
});

/** PUT /api/fiber-odps/:id — move / rename an ODP */
export const updateFiberOdp = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.fiberOdp.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('ODP tidak ditemukan');

  const input = req.body as Partial<FiberOdpInput>;

  // Guard the unique name constraint with a friendly message.
  if (input.name && input.name !== existing.name) {
    const duplicate = await prisma.fiberOdp.findUnique({ where: { name: input.name } });
    if (duplicate) throw BadRequest(`ODP dengan nama "${input.name}" sudah ada`);
  }

  const odp = await prisma.fiberOdp.update({
    where: { id: req.params.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.lat !== undefined ? { lat: input.lat } : {}),
      ...(input.lng !== undefined ? { lng: input.lng } : {}),
      ...(input.capacity !== undefined ? { capacity: input.capacity ?? null } : {}),
      ...(input.notes !== undefined ? { notes: input.notes ?? null } : {}),
    },
    include: { _count: { select: { customers: true } } },
  });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'UPDATE_FIBER_ODP',
    entity: 'FiberOdp',
    entityId: odp.id,
    detail: { name: odp.name, lat: odp.lat, lng: odp.lng },
  });

  res.json({ success: true, data: odp });
});

/** DELETE /api/fiber-odps/:id — remove an ODP (blocked while clients are attached) */
export const deleteFiberOdp = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.fiberOdp.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { customers: true } } },
  });
  if (!existing) throw NotFound('ODP tidak ditemukan');

  if (existing._count.customers > 0) {
    throw BadRequest(
      `ODP "${existing.name}" masih memiliki ${existing._count.customers} pelanggan tertaut`,
    );
  }

  await prisma.fiberOdp.delete({ where: { id: req.params.id } });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'DELETE_FIBER_ODP',
    entity: 'FiberOdp',
    entityId: existing.id,
    detail: { name: existing.name },
  });

  res.json({ success: true, message: 'ODP berhasil dihapus' });
});
