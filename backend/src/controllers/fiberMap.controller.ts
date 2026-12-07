import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';

// Owns the "Peta Jaringan (Maps)" menu endpoint.
// Moved out of /api/dashboard so the menu can be tested through its own URL.

/**
 * GET /api/fiber-map
 *
 * Geographic (Google-Maps style) view of the FTTH network.
 *
 * Unlike `network-map` (a logical/schematic topology), this returns real-world
 * coordinates so the frontend can render markers on a map tile layer:
 *   - ODP markers  -> placed at the average (centroid) of its clients' coords;
 *                     when no client has coordinates yet, falls back to a
 *                     deterministic offset near the network center so the ODP
 *                     still appears on the map.
 *   - Client markers -> each customer's `latitude`/`longitude` (if set).
 *   - FO edges -> fiber-optic cable routes: ODP -> its clients, and (when the
 *                 serving router has coordinates) router/OLT -> ODP.
 *
 * `bounds` gives the frontend a ready-made `fitBounds` target.
 */
export const getFiberMap = asyncHandler(async (_req: Request, res: Response) => {
  const [routers, customers, savedRoutes, fiberOdps] = await Promise.all([
    prisma.mikrotikRouter.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, ipAddress: true, isActive: true },
    }),
    prisma.customer.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        address: true,
        odpName: true,
        odpPort: true,
        opticalPower: true,
        status: true,
        routerId: true,
        odpId: true,
        latitude: true,
        longitude: true,
      },
    }),
    prisma.fiberRoute.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.fiberOdp.findMany({ orderBy: { name: 'asc' } }),
  ]);

  // Lookup of manually drawn routes keyed by "<sourceId>=><targetId>".
  // When a match exists we render the drawn waypoints instead of a straight line.
  const routeByEndpoint = new Map<
    string,
    { id: string; waypoints: [number, number][]; color: string | null; lengthMeter: number | null }
  >();
  for (const route of savedRoutes) {
    const key = `${route.sourceId}=>${route.targetId ?? ''}`;
    routeByEndpoint.set(key, {
      id: route.id,
      waypoints: Array.isArray(route.waypoints) ? (route.waypoints as [number, number][]) : [],
      color: route.color,
      lengthMeter: route.lengthMeter,
    });
  }

  interface GeoPoint {
    id: string;
    kind: 'OLT' | 'ODP' | 'CLIENT';
    label: string;
    detail?: string;
    status: string;
    lat: number;
    lng: number;
  }
  interface GeoEdge {
    id: string;
    source: string;
    target: string;
    kind: 'FO';
    /** Manually drawn polyline [[lat,lng],...]; null => let the FE draw a straight line. */
    waypoints: [number, number][] | null;
    /** Saved FiberRoute id (null when this edge is still auto-generated). */
    routeId: string | null;
    /** Custom polyline color for drawn routes. */
    color: string | null;
    /** Estimated cable length in meters (drawn routes only). */
    lengthMeter: number | null;
  }

  // Attach any manually drawn route (waypoints) that matches this FO edge.
  // Falls back to a straight line (waypoints: null) when no route exists yet.
  const pushEdge = (source: string, target: string) => {
    const route = routeByEndpoint.get(`${source}=>${target}`) ?? null;
    edges.push({
      id: route ? `route-${route.id}` : `edge-${source}-${target}`,
      source,
      target,
      kind: 'FO',
      waypoints: route && route.waypoints.length >= 2 ? route.waypoints : null,
      routeId: route?.id ?? null,
      color: route?.color ?? null,
      lengthMeter: route?.lengthMeter ?? null,
    });
  };

  // Default center (Bandung) used when no coordinates exist anywhere yet.
  const DEFAULT_CENTER = { lat: -6.914744, lng: 107.60981 };

  const points: GeoPoint[] = [];
  const edges: GeoEdge[] = [];

  // ---- Tier 1: routers act as the OLT / core uplink --------------------
  // Routers have no coordinates in the schema; anchor them near the default
  // center so the FO uplink edge can still be drawn on the map.
  const routerPoints = new Map<string, GeoPoint>();
  routers.forEach((router, index) => {
    const point: GeoPoint = {
      id: `olt-${router.id}`,
      kind: 'OLT',
      label: router.name,
      detail: `OLT • ${router.ipAddress}`,
      status: router.isActive ? 'ACTIVE' : 'INACTIVE',
      lat: DEFAULT_CENTER.lat + index * 0.004,
      lng: DEFAULT_CENTER.lng + index * 0.004,
    };
    routerPoints.set(router.id, point);
    points.push(point);
  });

  // ---- Resolve the ODP anchor for every customer -----------------------
  // A customer is attached to a manually placed FiberOdp either through the
  // explicit `odpId` link or by matching the legacy free-text `odpName`.
  const odpById = new Map(fiberOdps.map((o) => [o.id, o]));
  const odpByName = new Map(fiberOdps.map((o) => [o.name, o]));

  const clientWithCoords = customers.filter(
    (c) => typeof c.latitude === 'number' && typeof c.longitude === 'number',
  );
  const hasAnyCoord = clientWithCoords.length > 0;
  const globalCenter = hasAnyCoord
    ? {
        lat: clientWithCoords.reduce((s, c) => s + (c.latitude as number), 0) / clientWithCoords.length,
        lng: clientWithCoords.reduce((s, c) => s + (c.longitude as number), 0) / clientWithCoords.length,
      }
    : DEFAULT_CENTER;

  /** Which resolved FiberOdp (if any) owns this customer. */
  const resolvedOdpFor = (customer: (typeof customers)[number]) =>
    (customer.odpId ? odpById.get(customer.odpId) : undefined) ??
    (customer.odpName ? odpByName.get(customer.odpName.trim()) : undefined);

  // Clients that are NOT linked to a saved ODP fall back to the legacy
  // name-based grouping so nothing disappears from the map.
  const legacyGroups = new Map<string, typeof customers>();
  for (const customer of customers) {
    if (resolvedOdpFor(customer)) continue;
    const key = customer.odpName?.trim() || 'ODP-TANPA-NAMA';
    const group = legacyGroups.get(key);
    if (group) group.push(customer);
    else legacyGroups.set(key, [customer]);
  }

  /** ODP node id used by edges; saved ODPs key off their uuid. */
  const odpNodeId = (odp: { id: string; name: string }) => `odp-${odp.id}`;
  const legacyNodeId = (name: string) => `odp-legacy-${name}`;

  // ---- Tier 2/3: ODP nodes -------------------------------------------
  // The uplink edge (OLT -> ODP) is derived from the attached customers.
  const uplinkFor = (group: typeof customers) => {
    const routerId = group[0]?.routerId && routerPoints.has(group[0].routerId)
      ? group[0].routerId
      : routers[0]?.id;
    return routerId ? routerPoints.get(routerId) : undefined;
  };

  /** Push the ODP node + its OLT uplink edge, then all attached clients. */
  const emitOdp = (args: {
    nodeId: string;
    label: string;
    detail: string;
    lat: number;
    lng: number;
    group: typeof customers;
  }) => {
    const { nodeId, label, detail, lat, lng, group } = args;
    points.push({ id: nodeId, kind: 'ODP', label, detail, status: 'ACTIVE', lat, lng });

    const uplinkPoint = uplinkFor(group);
    if (uplinkPoint) pushEdge(uplinkPoint.id, nodeId);

    // ---- Tier 4: client nodes + distribution FO edges -----------------
    for (const customer of group) {
      const hasCoord = typeof customer.latitude === 'number' && typeof customer.longitude === 'number';
      const clientId = `client-${customer.id}`;
      points.push({
        id: clientId,
        kind: 'CLIENT',
        label: customer.name,
        detail: `${label} • Port ${customer.odpPort} • ${customer.opticalPower}`,
        status: customer.status,
        lat: hasCoord ? (customer.latitude as number) : lat + 0.0008,
        lng: hasCoord ? (customer.longitude as number) : lng + 0.0008,
      });
      pushEdge(nodeId, clientId);
    }
  };

  // ---- Saved ODPs (authoritative position from the FiberOdp table) ----
  const savedOdpGroups = new Map<string, typeof customers>();
  for (const customer of customers) {
    const odp = resolvedOdpFor(customer);
    if (!odp) continue;
    const group = savedOdpGroups.get(odp.id);
    if (group) group.push(customer);
    else savedOdpGroups.set(odp.id, [customer]);
  }

  for (const odp of fiberOdps) {
    const group = savedOdpGroups.get(odp.id) ?? [];
    emitOdp({
      nodeId: odpNodeId(odp),
      label: odp.name,
      detail: `Optical Distribution Point • ${group.length} pelanggan${
        odp.capacity ? ` • kapasitas ${odp.capacity} port` : ''
      }`,
      lat: odp.lat,
      lng: odp.lng,
      group,
    });
  }

  // ---- Legacy ODPs (customers with an odpName but no saved ODP row) ---
  let legacyIndex = 0;
  for (const [odpName, group] of legacyGroups) {
    const withCoords = group.filter(
      (c) => typeof c.latitude === 'number' && typeof c.longitude === 'number',
    );

    let lat: number;
    let lng: number;
    if (withCoords.length > 0) {
      lat = withCoords.reduce((s, c) => s + (c.latitude as number), 0) / withCoords.length;
      lng = withCoords.reduce((s, c) => s + (c.longitude as number), 0) / withCoords.length;
    } else {
      // Deterministic spiral offset so unresolved ODPs don't overlap at center.
      const angle = (legacyIndex * 2 * Math.PI) / Math.max(legacyGroups.size, 1);
      lat = globalCenter.lat + Math.cos(angle) * 0.01;
      lng = globalCenter.lng + Math.sin(angle) * 0.01;
    }
    legacyIndex += 1;

    emitOdp({
      nodeId: legacyNodeId(odpName),
      label: odpName,
      detail: `Optical Distribution Point • ${group.length} pelanggan (belum dipetakan)`,
      lat,
      lng,
      group,
    });
  }

  // ---- Bounds for the frontend to fit the view ------------------------
  let bounds: { minLat: number; minLng: number; maxLat: number; maxLng: number } | null = null;
  if (points.length > 0) {
    const lats = points.map((p) => p.lat);
    const lngs = points.map((p) => p.lng);
    bounds = {
      minLat: Math.min(...lats),
      minLng: Math.min(...lngs),
      maxLat: Math.max(...lats),
      maxLng: Math.max(...lngs),
    };
  }

  res.json({
    success: true,
    data: {
      points,
      edges,
      bounds,
      summary: {
        olt: routers.length,
        odp: fiberOdps.length + legacyGroups.size,
        client: customers.length,
        withCoordinates: clientWithCoords.length,
      },
    },
  });
});
