import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockExternalServices, prismaMock } from '../../tests/integration/helpers';

mockExternalServices();

const { logActivity } = await import('../../src/utils/activityLog');

/**
 * The activity log is the audit trail for money and access changes. If it
 * silently fails to write, we lose the ability to answer "who isolated this
 * customer?" — so these tests assert both the write and the fail-safe.
 */
describe('logActivity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes an audit row with the given fields', async () => {
    prismaMock.activityLog.create.mockResolvedValue({ id: 'log-1' });

    await logActivity({
      actor: 'admin-1',
      action: 'CUSTOMER_ISOLATE',
      entity: 'Customer',
      entityId: 'cust-1',
      detail: { reason: 'overdue' },
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor: 'admin-1',
        action: 'CUSTOMER_ISOLATE',
        entity: 'Customer',
        entityId: 'cust-1',
        detail: { reason: 'overdue' },
      }),
    });
  });

  it('omits optional fields rather than writing placeholder values', async () => {
    prismaMock.activityLog.create.mockResolvedValue({ id: 'log-2' });

    await logActivity({ actor: 'system:cron', action: 'BILLING_RUN' });

    const data = prismaMock.activityLog.create.mock.calls[0][0].data;
    expect(data.entity).toBeUndefined();
    expect(data.entityId).toBeUndefined();
    expect(data.detail).toBeUndefined();
  });

  it('passes a structured detail payload through unchanged', async () => {
    prismaMock.activityLog.create.mockResolvedValue({ id: 'log-3' });
    const detail = { created: 12, skipped: 3, periodMonth: 4 };

    await logActivity({ actor: 'system:cron', action: 'BILLING_RUN', detail });

    expect(prismaMock.activityLog.create.mock.calls[0][0].data.detail).toEqual(detail);
  });

  it('never throws when the write fails — auditing must not break the request', async () => {
    prismaMock.activityLog.create.mockRejectedValue(new Error('table missing'));

    await expect(logActivity({ actor: 'admin-1', action: 'LOGIN' })).resolves.toBeUndefined();
  });
});
