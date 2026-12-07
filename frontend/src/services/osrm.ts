import type { FiberWaypoint } from '../types';

/**
 * Public OSRM demo server — free, no API key required.
 * Docs: http://project-osrm.org/docs/v5.24.0/api/
 *
 * NOTE: this is a community demo instance and is rate-limited / best-effort.
 * If it is unreachable the caller should fall back to a manual straight line.
 */
const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving';

interface OsrmRouteResponse {
  code: string;
  routes?: Array<{ geometry?: { coordinates?: [number, number][] } }>;
}

/**
 * Ask OSRM for a driving route between waypoints that follows real roads.
 * Returns the polyline as `[lat, lng]` pairs (OSRM returns `[lng, lat]`).
 * Throws when the service is unreachable or returns no route.
 */
export async function fetchRoadRoute(waypoints: FiberWaypoint[]): Promise<FiberWaypoint[]> {
  if (waypoints.length < 2) return waypoints;

  // OSRM expects "lng,lat;lng,lat;..." and geometry as GeoJSON coordinates.
  const coords = waypoints.map(([lat, lng]) => `${lng},${lat}`).join(';');
  const url = `${OSRM_BASE}/${coords}?overview=full&geometries=geojson`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const json = (await res.json()) as OsrmRouteResponse;
    const coordsOut = json.routes?.[0]?.geometry?.coordinates;
    if (json.code !== 'Ok' || !coordsOut || coordsOut.length < 2) {
      throw new Error('OSRM tidak menemukan rute');
    }
    // GeoJSON gives [lng, lat] — flip to our [lat, lng] convention.
    return coordsOut.map(([lng, lat]) => [lat, lng] as FiberWaypoint);
  } finally {
    clearTimeout(timeout);
  }
}

/** Great-circle (Haversine) distance in meters between two [lat, lng] points. */
export function haversineMeters(a: FiberWaypoint, b: FiberWaypoint): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Total polyline length in meters (summed over consecutive waypoints). */
export function polylineLength(waypoints: FiberWaypoint[]): number {
  let total = 0;
  for (let i = 1; i < waypoints.length; i += 1) {
    total += haversineMeters(waypoints[i - 1], waypoints[i]);
  }
  return Math.round(total);
}

/** Human friendly length, e.g. "1,24 km" or "480 m". */
export function formatLength(meters: number | null | undefined): string {
  if (!meters || meters <= 0) return '-';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2).replace('.', ',')} km`;
  return `${Math.round(meters)} m`;
}
