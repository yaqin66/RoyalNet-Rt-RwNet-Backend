import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { BadRequest, Conflict, NotFound } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import type { PackageInput } from '../validators';
import {
  PPP_OWNER_BILLING,
  buildSyncPayload,
  queuePackageProfileJob,
  resolvePackageRouterId,
  syncComment,
} from '../services/packageProfile.service';
import { listPppProfilesDetailed, describeRouterError } from '../services/mikrotik.service';
import type { Package } from '@prisma/client';
import type { PppProfileRow } from '../services/mikrotik.service';

/**
 * Short-lived cache for `GET /api/packages/ppp-profiles`.
 *
 * The Paket Internet page loads this list on every render, and each call opens a
 * connection to RouterOS. On a high-latency link that made the page feel stuck,
 * so results are memoised for `PPP_PROFILE_CACHE_TTL_MS`. `?refresh=true`
 * bypasses the cache when an admin has just changed something in Winbox.
 *
 * A failed lookup is NOT cached: a dead router must be retried on the next
 * request rather than pinning an error for the whole TTL.
 */
const PPP_PROFILE_CACHE_TTL_MS = 30_000;

interface ProfileCacheEntry {
  at: number;
  profiles: PppProfileRow[];
}

const pppProfileCache = new Map<string, ProfileCacheEntry>();

function readProfileCache(routerId: string): PppProfileRow[] | null {
  const hit = pppProfileCache.get(routerId);
  if (!hit) return null;
  if (Date.now() - hit.at > PPP_PROFILE_CACHE_TTL_MS) {
    pppProfileCache.delete(routerId);
    return null;
  }
  return hit.profiles;
}

function writeProfileCache(routerId: string, profiles: PppProfileRow[]): void {
  pppProfileCache.set(routerId, { at: Date.now(), profiles });
}

/** Exposed so a sync/save can drop a stale entry immediately. */
export function invalidatePppProfileCache(routerId?: string | null): void {
  if (routerId) pppProfileCache.delete(routerId);
  else pppProfileCache.clear();
}

/** GET /api/packages/ppp-profiles — profiles that exist on the router. */
export const listRouterPppProfiles = asyncHandler(async (req: Request, res: Response) => {
  const routerId = (req.query.routerId as string | undefined) || null;
  const refresh = req.query.refresh === 'true' || req.query.refresh === '1';
  const resolved = await resolvePackageRouterId(routerId);

  if (!resolved) {
    res.json({
      success: true,
      data: { routerId: null, sync: false, error: 'Belum ada router aktif.', profiles: [] },
    });
    return;
  }

  const router = await prisma.mikrotikRouter.findUnique({
    where: { id: resolved },
    select: { id: true, name: true },
  });

  if (!refresh) {
    const cached = readProfileCache(resolved);
    if (cached) {
      res.json({
        success: true,
        data: {
          routerId: resolved,
          routerName: router?.name ?? null,
          sync: true,
          cached: true,
          profiles: cached,
        },
      });
      return;
    }
  }

  try {
    const profiles = await listPppProfilesDetailed(resolved);
    writeProfileCache(resolved, profiles);
    res.json({
      success: true,
      data: {
        routerId: resolved,
        routerName: router?.name ?? null,
        sync: true,
        cached: false,
        profiles,
      },
    });
  } catch (err) {
    // A dead router must not break the Paket menu: report it and let the admin
    // keep typing the profile name manually.
    res.json({
      success: true,
      data: {
        routerId: resolved,
        routerName: router?.name ?? null,
        sync: false,
        cached: false,
        error: describeRouterError(err),
        profiles: [],
      },
    });
  }
});

/**
 * Reject a profile name already used by another active package. Two packages
 * sharing one PPP profile would fight over its rate-limit, so the last save
 * would silently win — better to refuse.
 */
async function assertProfileNameFree(name: string, exceptPackageId?: string): Promise<void> {
  const clash = await prisma.package.findFirst({
    where: {
      mikrotikProfileName: name,
      isActive: true,
      ...(exceptPackageId ? { id: { not: exceptPackageId } } : {}),
    },
    select: { name: true },
  });
  if (clash) {
    throw Conflict(
      `Profil "${name}" sudah dipakai paket aktif "${clash.name}". ` +
        'Satu profil PPP hanya boleh dipakai satu paket.',
    );
  }
}

/**
 * Queue reconciliation for one package.
 *
 * `previousProfile` is the name the package used before the edit: when it
 * changed, the old profile is removed from the router — but only if this app
 * created it and no other package still points at it.
 */
async function queueSyncForPackage(
  pkg: Package,
  options: { previousProfile?: string; routerId?: string | null } = {},
): Promise<void> {
  const { previousProfile } = options;

  if (previousProfile && previousProfile !== pkg.mikrotikProfileName) {
    const stillUsed = await prisma.package.findFirst({
      where: { mikrotikProfileName: previousProfile },
      select: { id: true },
    });
    if (!stillUsed && pkg.pppProfileOwner === PPP_OWNER_BILLING) {
      await queuePackageProfileJob({
        jobType: 'DELETE_PROFILE',
        packageId: pkg.id,
        profile: previousProfile,
        routerId: options.routerId,
      });
    }
  }

  const built = buildSyncPayload(pkg);
  await queuePackageProfileJob({
    jobType: 'SYNC_PROFILE',
    packageId: pkg.id,
    profile: pkg.mikrotikProfileName,
    // When the limit is invalid the job records the reason in the Jobs menu
    // instead of failing the save that already succeeded.
    rateLimit: built.ok ? built.rateLimit : undefined,
    localAddress: pkg.pppLocalAddress,
    comment: syncComment(pkg.name),
    routerId: options.routerId,
  });

  // A profile was created/renamed/deleted, so the cached profile list no longer
  // matches the router. Dropping it keeps the Paket Internet badges honest.
  invalidatePppProfileCache();
}

/** GET /api/packages */
export const listPackages = asyncHandler(async (req: Request, res: Response) => {
  const includeInactive = req.query.includeInactive === 'true';
  const packages = await prisma.package.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: { price: 'asc' },
    include: { _count: { select: { customers: true } } },
  });
  res.json({ success: true, data: packages });
});

/** GET /api/packages/:id */
export const getPackage = asyncHandler(async (req: Request, res: Response) => {
  const pkg = await prisma.package.findUnique({ where: { id: req.params.id } });
  if (!pkg) throw NotFound('Paket tidak ditemukan');
  res.json({ success: true, data: pkg });
});

/** POST /api/packages */
export const createPackage = asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as PackageInput;
  await assertProfileNameFree(body.mikrotikProfileName);

  const rateLimit = buildSyncPayload({
    id: '',
    mikrotikProfileName: body.mikrotikProfileName,
    speedLimit: body.speedLimit,
    pppLocalAddress: body.pppLocalAddress ?? null,
  });
  if (!rateLimit.ok) throw BadRequest(rateLimit.message);

  const pkg = await prisma.package.create({
    data: {
      name: body.name,
      mikrotikProfileName: body.mikrotikProfileName,
      price: body.price,
      speedLimit: body.speedLimit,
      isActive: body.isActive,
      pppLocalAddress: body.pppLocalAddress ?? null,
      // This app owns every profile it creates, and may therefore delete it too.
      pppProfileOwner: PPP_OWNER_BILLING,
      pppSyncedName: body.mikrotikProfileName,
    },
  });

  await queueSyncForPackage(pkg);

  await logActivity({
    actor: req.admin!.email,
    action: 'CREATE_PACKAGE',
    entity: 'Package',
    entityId: pkg.id,
  });

  res.status(201).json({ success: true, data: pkg });
});

/** PUT /api/packages/:id */
export const updatePackage = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.package.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('Paket tidak ditemukan');

  const body = req.body as Partial<PackageInput>;
  const nextProfile = body.mikrotikProfileName ?? existing.mikrotikProfileName;
  if (nextProfile !== existing.mikrotikProfileName) {
    await assertProfileNameFree(nextProfile, existing.id);
  }

  const rateLimit = buildSyncPayload({
    id: existing.id,
    mikrotikProfileName: nextProfile,
    speedLimit: body.speedLimit ?? existing.speedLimit,
    pppLocalAddress: existing.pppLocalAddress,
  });
  if (!rateLimit.ok) throw BadRequest(rateLimit.message);

  const pkg = await prisma.package.update({
    where: { id: req.params.id },
    data: {
      name: body.name,
      mikrotikProfileName: body.mikrotikProfileName,
      price: body.price,
      speedLimit: body.speedLimit,
      isActive: body.isActive,
      pppLocalAddress: body.pppLocalAddress,
      pppSyncedName: nextProfile,
    },
  });

  await queueSyncForPackage(pkg, { previousProfile: existing.mikrotikProfileName });

  await logActivity({
    actor: req.admin!.email,
    action: 'UPDATE_PACKAGE',
    entity: 'Package',
    entityId: pkg.id,
  });

  res.json({ success: true, data: pkg });
});

/** DELETE /api/packages/:id */
export const deletePackage = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.package.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { customers: true } } },
  });
  if (!existing) throw NotFound('Paket tidak ditemukan');

  if (existing._count.customers > 0) {
    // Soft delete to keep referential integrity.
    const pkg = await prisma.package.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });
    await logActivity({
      actor: req.admin!.email,
      action: 'DEACTIVATE_PACKAGE',
      entity: 'Package',
      entityId: pkg.id,
    });
    res.json({ success: true, data: pkg, message: 'Paket dinonaktifkan karena masih dipakai pelanggan' });
    return;
  }

  await prisma.package.delete({ where: { id: req.params.id } });

  // The PPP profile follows the package, but only when nothing else still
  // points at that name — otherwise the profile is left untouched.
  const shared = await prisma.package.findFirst({
    where: { mikrotikProfileName: existing.mikrotikProfileName },
    select: { id: true },
  });
  if (!shared) {
    await queuePackageProfileJob({
      jobType: 'DELETE_PROFILE',
      packageId: existing.id,
      profile: existing.mikrotikProfileName,
    });
  }
  // The cached profile list is now stale — drop it so the next render of the
  // Paket Internet page reads the router again.
  invalidatePppProfileCache();

  await logActivity({
    actor: req.admin!.email,
    action: 'DELETE_PACKAGE',
    entity: 'Package',
    entityId: req.params.id,
  });
  res.json({
    success: true,
    message: shared
      ? 'Paket dihapus (profil PPP tetap dipakai paket lain)'
      : `Paket dihapus, profil "${existing.mikrotikProfileName}" akan dihapus dari router`,
  });
});

/** POST /api/packages/:id/sync — force one package onto the router. */
export const syncPackage = asyncHandler(async (req: Request, res: Response) => {
  const pkg = await prisma.package.findUnique({ where: { id: req.params.id } });
  if (!pkg) throw NotFound('Paket tidak ditemukan');

  const built = buildSyncPayload(pkg);
  if (!built.ok) throw BadRequest(built.message);

  const routerId = await resolvePackageRouterId(req.query.routerId as string | undefined);
  if (!routerId) {
    throw BadRequest(
      'Belum ada router aktif. Tambahkan router di menu Router MikroTik terlebih dahulu.',
    );
  }

  await queuePackageProfileJob({
    jobType: 'SYNC_PROFILE',
    packageId: pkg.id,
    profile: pkg.mikrotikProfileName,
    rateLimit: built.rateLimit,
    localAddress: pkg.pppLocalAddress,
    comment: syncComment(pkg.name),
    routerId,
  });

  // Claim ownership on first manual sync: from now on the app owns this name.
  await prisma.package.update({
    where: { id: pkg.id },
    data: {
      pppProfileOwner: pkg.pppProfileOwner ?? PPP_OWNER_BILLING,
      pppSyncedName: pkg.mikrotikProfileName,
    },
  });

  await logActivity({
    actor: req.admin!.email,
    action: 'SYNC_PACKAGE_PROFILE',
    entity: 'Package',
    entityId: pkg.id,
  });

  invalidatePppProfileCache(routerId);

  res.status(202).json({
    success: true,
    data: { packageId: pkg.id, profile: pkg.mikrotikProfileName, rateLimit: built.rateLimit },
    message:
      `Profil "${pkg.mikrotikProfileName}" sedang disinkronkan ke router. ` +
      'Pantau hasilnya di menu Antrean Router.',
  });
});

/** POST /api/packages/sync — re-apply every active package (idempotent). */
export const syncAllPackages = asyncHandler(async (req: Request, res: Response) => {
  const routerId = await resolvePackageRouterId(req.query.routerId as string | undefined);
  if (!routerId) {
    throw BadRequest(
      'Belum ada router aktif. Tambahkan router di menu Router MikroTik terlebih dahulu.',
    );
  }

  const packages = await prisma.package.findMany({ where: { isActive: true } });
  const queued: string[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];

  for (const pkg of packages) {
    const built = buildSyncPayload(pkg);
    if (!built.ok) {
      skipped.push({ name: pkg.name, reason: built.message });
      continue;
    }
    await queuePackageProfileJob({
      jobType: 'SYNC_PROFILE',
      packageId: pkg.id,
      profile: pkg.mikrotikProfileName,
      rateLimit: built.rateLimit,
      localAddress: pkg.pppLocalAddress,
      comment: syncComment(pkg.name),
      routerId,
    });
    await prisma.package
      .update({
        where: { id: pkg.id },
        data: {
          pppProfileOwner: pkg.pppProfileOwner ?? PPP_OWNER_BILLING,
          pppSyncedName: pkg.mikrotikProfileName,
        },
      })
      .catch(() => undefined);
    queued.push(pkg.name);
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'SYNC_ALL_PACKAGE_PROFILES',
    entity: 'Package',
    entityId: routerId,
  });

  invalidatePppProfileCache(routerId);

  res.status(202).json({
    success: true,
    data: { routerId, queued, skipped },
    message:
      `${queued.length} profil paket sedang disinkronkan ke router` +
      (skipped.length > 0 ? `, ${skipped.length} dilewati (limit kecepatan tidak valid)` : '') +
      '.',
  });
});

