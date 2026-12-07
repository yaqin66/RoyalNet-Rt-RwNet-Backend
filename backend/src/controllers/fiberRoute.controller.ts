import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { NotFound, BadRequest } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import type { FiberRouteInput } from '../validators';

type Waypoint = [number, number];

/** Validate + normalise the `waypoints` JSON column into an array of [lat, lng]. */
function toWaypoints(value: unknown): Waypoint[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (p): p is [number, number] =>
        Array.isArray(p) &&
        p.length >= 2 &&
        Number.isFinite(Number(p[0])) &&
        Number.isFinite(Number(p[1])),
    )
    .map((p) => [Number(p[0]), Number(p[1])] as Waypoint);
}

/** Great-circle (Haversine) distance in meters between two waypoints. */
function haversine(a: Waypoint, b: Waypoint): number {
  const R = 6371000; // earth radius (m)
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Total route length (meters) summed across all consecutive waypoints. */
function routeLength(waypoints: Waypoint[]): number {
  let total = 0;
  for (let i = 1; i < waypoints.length; i += 1) {
    total += haversine(waypoints[i - 1], waypoints[i]);
  }
  return Math.round(total);
}

/** Shape a FiberRoute row for the API (waypoints typed, length filled in). */
function serializeRoute(row: {
  id: string;
  name: string;
  sourceType: string;
  sourceId: string;
  targetType: string;
  targetId: string | null;
  cableType: string;
  coreCount: number | null;
  lengthMeter: number | null;
  waypoints: unknown;
  color: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const waypoints = toWaypoints(row.waypoints);
  return {
    ...row,
    waypoints,
    lengthMeter: row.lengthMeter ?? routeLength(waypoints),
  };
}

/** GET /api/fiber-routes — list every manually drawn fiber route */
export const listFiberRoutes = asyncHandler(async (_req: Request, res: Response) => {
  const routes = await prisma.fiberRoute.findMany({ orderBy: { createdAt: 'asc' } });
  res.json({ success: true, data: routes.map(serializeRoute) });
});

/** GET /api/fiber-routes/:id — a single fiber route */
export const getFiberRoute = asyncHandler(async (req: Request, res: Response) => {
  const route = await prisma.fiberRoute.findUnique({ where: { id: req.params.id } });
  if (!route) throw NotFound('Jalur FO tidak ditemukan');
  res.json({ success: true, data: serializeRoute(route) });
});

/** POST /api/fiber-routes — persist a newly drawn fiber route */
export const createFiberRoute = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as FiberRouteInput;
  const waypoints = toWaypoints(input.waypoints);
  if (waypoints.length < 2) throw BadRequest('Minimal 2 titik untuk membentuk jalur');

  const route = await prisma.fiberRoute.create({
    data: {
      name: input.name,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      cableType: input.cableType,
      coreCount: input.coreCount ?? null,
      lengthMeter: input.lengthMeter ?? routeLength(waypoints),
      waypoints: waypoints as unknown as never,
      color: input.color ?? null,
      notes: input.notes ?? null,
    },
  });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'CREATE_FIBER_ROUTE',
    entity: 'FiberRoute',
    entityId: route.id,
    detail: { name: route.name, points: waypoints.length },
  });

  res.status(201).json({ success: true, data: serializeRoute(route) });
});

/** PUT /api/fiber-routes/:id — update waypoints / metadata */
export const updateFiberRoute = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.fiberRoute.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('Jalur FO tidak ditemukan');

  const input = req.body as Partial<FiberRouteInput>;
  const waypoints = input.waypoints ? toWaypoints(input.waypoints) : toWaypoints(existing.waypoints);
  if (waypoints.length < 2) throw BadRequest('Minimal 2 titik untuk membentuk jalur');

  const route = await prisma.fiberRoute.update({
    where: { id: req.params.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.sourceType !== undefined ? { sourceType: input.sourceType } : {}),
      ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
      ...(input.targetType !== undefined ? { targetType: input.targetType } : {}),
      ...(input.targetId !== undefined ? { targetId: input.targetId ?? null } : {}),
      ...(input.cableType !== undefined ? { cableType: input.cableType } : {}),
      ...(input.coreCount !== undefined ? { coreCount: input.coreCount ?? null } : {}),
      ...(input.color !== undefined ? { color: input.color ?? null } : {}),
      ...(input.notes !== undefined ? { notes: input.notes ?? null } : {}),
      waypoints: waypoints as unknown as never,
      lengthMeter: routeLength(waypoints),
    },
  });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'UPDATE_FIBER_ROUTE',
    entity: 'FiberRoute',
    entityId: route.id,
    detail: { name: route.name, points: waypoints.length },
  });

  res.json({ success: true, data: serializeRoute(route) });
});

/** DELETE /api/fiber-routes/:id — remove a fiber route */
export const deleteFiberRoute = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.fiberRoute.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('Jalur FO tidak ditemukan');

  await prisma.fiberRoute.delete({ where: { id: req.params.id } });

  await logActivity({
    actor: req.admin?.email ?? 'system',
    action: 'DELETE_FIBER_ROUTE',
    entity: 'FiberRoute',
    entityId: existing.id,
    detail: { name: existing.name },
  });

  res.json({ success: true, message: 'Jalur FO berhasil dihapus' });
});
