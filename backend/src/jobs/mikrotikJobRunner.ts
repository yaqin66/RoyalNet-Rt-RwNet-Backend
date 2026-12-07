import { prisma } from '../config/prisma';
import {
  createPppoeSecret,
  setProfileAndDisconnect,
  updatePppoeProfile,
  disconnectActiveSession,
  listPppProfiles,
  upsertPppProfile,
  removePppProfile,
} from '../services/mikrotik.service';
import type { MikrotikJobData } from './queues/mikrotik.queue';

/**
 * Execute one MikroTik job against the router.
 *
 * Shared by the BullMQ worker and the inline (Redis-less) fallback so both
 * paths perform byte-identical work — the only difference is *when* it runs.
 */
export async function executeMikrotikJob(data: MikrotikJobData): Promise<void> {
  switch (data.jobType) {
    case 'CREATE_SECRET': {
      if (!data.password || !data.profile) {
        throw new Error('CREATE_SECRET membutuhkan password dan profile');
      }
      // Fail with an actionable message instead of letting RouterOS reject an
      // unknown profile ("input does not match any value of profile"). This is
      // the #1 cause of "pelanggan ada di web tapi tidak muncul di PPP secrets".
      const profiles = await listPppProfiles(data.routerId);
      if (!profiles.includes(data.profile)) {
        throw new Error(
          `PPP profile "${data.profile}" tidak ada di router. ` +
            `Profile yang tersedia: ${profiles.join(', ')}. ` +
            `Buat profile tersebut di Winbox (PPP > Profiles) atau ubah nama ` +
            `profile di menu Paket.`,
        );
      }
      await createPppoeSecret(data.routerId, {
        username: data.username,
        password: data.password,
        profile: data.profile,
        comment: data.customerId ? `Customer ${data.customerId}` : undefined,
      });
      break;
    }
    case 'UPDATE_PROFILE': {
      if (!data.profile) throw new Error('UPDATE_PROFILE membutuhkan profile');
      await updatePppoeProfile(data.routerId, data.username, data.profile);
      break;
    }
    case 'DISCONNECT_SESSION': {
      await disconnectActiveSession(data.routerId, data.username);
      break;
    }
    case 'SET_PROFILE_AND_DISCONNECT': {
      if (!data.profile) throw new Error('SET_PROFILE_AND_DISCONNECT membutuhkan profile');
      await setProfileAndDisconnect(data.routerId, data.username, data.profile);
      break;
    }
    case 'SYNC_PROFILE': {
      // The Paket Internet menu owns this profile: create it when it is missing
      // and overwrite rate-limit/local-address when the package changed.
      if (!data.profile) throw new Error('SYNC_PROFILE membutuhkan nama profile');
      if (!data.rateLimit) throw new Error('SYNC_PROFILE membutuhkan rate-limit');
      await upsertPppProfile(data.routerId, {
        name: data.profile,
        rateLimit: data.rateLimit,
        localAddress: data.localAddress ?? null,
        comment:
          data.comment ??
          (data.customerId ? `Paket ${data.customerId} — dikelola ISP Billing` : undefined),
      });
      break;
    }
    case 'DELETE_PROFILE': {
      if (!data.profile) throw new Error('DELETE_PROFILE membutuhkan nama profile');
      // Guard: never remove a profile that a package still points at. The job
      // payload is built from the DB, but the row may have changed since.
      const stillUsed = await prisma.package.findFirst({
        where: { mikrotikProfileName: data.profile, isActive: true },
        select: { name: true },
      });
      if (stillUsed) {
        throw new Error(
          `PPP profile "${data.profile}" masih dipakai paket aktif "${stillUsed.name}". ` +
            'Ubah profil paket tersebut lebih dulu.',
        );
      }
      await removePppProfile(data.routerId, data.profile);
      break;
    }
    default:
      throw new Error(`Job type tidak dikenal: ${String(data.jobType)}`);
  }
}

/** Mark the audit mirror row as PROCESSING. */
export async function markJobProcessing(jobRecordId: string): Promise<void> {
  await prisma.mikrotikJob
    .update({
      where: { id: jobRecordId },
      data: { status: 'PROCESSING', attempts: { increment: 1 } },
    })
    .catch(() => undefined);
}

/** Mark the audit mirror row as DONE. */
export async function markJobDone(jobRecordId: string): Promise<void> {
  await prisma.mikrotikJob
    .update({
      where: { id: jobRecordId },
      data: { status: 'DONE', processedAt: new Date(), lastError: null },
    })
    .catch(() => undefined);
}

/** Mark the audit mirror row as FAILED with the reason. */
export async function markJobFailed(jobRecordId: string, message: string): Promise<void> {
  await prisma.mikrotikJob
    .update({
      where: { id: jobRecordId },
      data: { status: 'FAILED', lastError: message },
    })
    .catch(() => undefined);
}
