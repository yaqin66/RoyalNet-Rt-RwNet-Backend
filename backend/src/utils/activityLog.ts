import { prisma } from '../config/prisma';
import { createLogger } from './logger';

const log = createLogger('activity-log');

/**
 * Write an audit log entry. Never throws so it cannot break the request flow.
 */
export async function logActivity(input: {
  actor: string;
  action: string;
  entity?: string;
  entityId?: string;
  detail?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.activityLog.create({
      data: {
        actor: input.actor,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId,
        detail: (input.detail as never) ?? undefined,
      },
    });
  } catch (err) {
    log.error('Gagal menyimpan entri activity log', {
      action: input.action,
      entity: input.entity,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
