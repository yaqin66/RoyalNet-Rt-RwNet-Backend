import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import type { Logger } from '../../src/core/logger.js';
import type { AuthConfig } from '../../src/modules/auth/config/authConfig.js';
import { hashPassword } from '../../src/modules/auth/services/passwordService.js';
import {
  PortalService,
} from '../../src/modules/portal/services/PortalService.js';

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const testAuthConfig: AuthConfig = {
  jwtSecret: 'super-secret-key-for-test-purposes-min-32-chars-long',
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 86400,
  cookieName: 'royalnet_test_cookie',
  cookieSecure: false,
  cookieSameSite: 'strict',
  cookiePath: '/auth',
  maxFailedLogins: 5,
  lockMinutes: 15,
};

interface FakeRow {
  [key: string]: unknown;
}

type QueryResult = { rows: FakeRow[]; rowCount: number | null };

function createFakePool(handlers: readonly { marker: string; rows: FakeRow[] }[]): Connectable<ReleasableClient> {
  const query = async (text: string): Promise<QueryResult> => {
    const sql = typeof text === 'string' ? text : '';
    for (const h of handlers) {
      if (sql.includes(h.marker)) {
        return { rows: h.rows, rowCount: h.rows.length };
      }
    }
    return { rows: [], rowCount: 0 };
  };

  const client: ReleasableClient = {
    query: query as unknown as ReleasableClient['query'],
    release: () => undefined,
  };

  return {
    connect: async () => client,
  };
}

describe('PortalService (Unit Test)', () => {
  it('login sukses mengembalikan token role customer dan profil lengkap', async () => {
    const validPassword = 'password123';
    const pwdHash = await hashPassword(validPassword);

    const pool = createFakePool([
      {
        marker: 'AND lower(c.customer_code) = lower($1)',
        rows: [
          {
            user_id: 10n,
            public_id: 'usr-uuid-1',
            username: 'budi_portal',
            password_hash: pwdHash,
            full_name: 'Budi Santoso',
            user_role: 'customer',
            is_active: true,
            failed_login_count: 0,
            locked_until: null,
            customer_id: 5n,
            customer_public_id: 'cust-uuid-5',
            customer_code: 'RN0001',
          },
        ],
      },
      {
        marker: 'UPDATE users',
        rows: [],
      },
      {
        marker: 'INSERT INTO audit_logs',
        rows: [],
      },
      {
        marker: 'WHERE c.id = $1',
        rows: [
          {
            customer_id: 5n,
            public_id: 'cust-uuid-5',
            customer_code: 'RN0001',
            full_name: 'Budi Santoso',
            phone: '08123456789',
            email: 'budi@example.com',
            address: 'Jl. Melati No. 10',
            service_type: 'pppoe',
            pppoe_username: 'budi_net',
            customer_status: 'active',
            isolate_status: 'normal',
            isolated_at: null,
            subscription_start_date: new Date('2026-11-01T00:00:00Z'),
            subscription_end_date: new Date('2026-12-01T00:00:00Z'),
            billing_cycle_day: 1,
            promise_to_pay_date: null,
            promise_to_pay_until: null,
            promise_to_pay_count: 0,
            balance_idr: 0n,
            plan_id: 2n,
            plan_nama: 'Home 20 Mbps',
            plan_speed_down_kbps: 20000,
            plan_speed_up_kbps: 20000,
            plan_monthly_price_idr: 150000n,
            plan_mikrotik_profile_name: 'default',
          },
        ],
      },
    ]);

    const service = new PortalService({
      pool,
      authConfig: testAuthConfig,
      logger: silentLogger,
      graceDays: 1,
    });

    const result = await service.login({
      customerCode: 'RN0001',
      password: validPassword,
      clientIp: '127.0.0.1',
      userAgent: 'JestTest',
      requestId: 'req-1',
    });

    assert.ok(result.accessToken);
    assert.equal(result.profile.customerCode, 'RN0001');
    assert.equal(result.profile.fullName, 'Budi Santoso');
    assert.equal(result.profile.planMonthlyPriceIdr, 150000);
    assert.equal(result.profile.planSpeedDownKbps, 20000);
  });
  it('login gagal dengan password salah melempar error UNAUTHORIZED', async () => {
    const validPassword = 'correctPassword123';
    const pwdHash = await hashPassword(validPassword);

    const pool = createFakePool([
      {
        marker: 'AND lower(c.customer_code) = lower($1)',
        rows: [
          {
            user_id: 10n,
            public_id: 'usr-uuid-1',
            username: 'budi_portal',
            password_hash: pwdHash,
            full_name: 'Budi Santoso',
            user_role: 'customer',
            is_active: true,
            failed_login_count: 0,
            locked_until: null,
            customer_id: 5n,
            customer_public_id: 'cust-uuid-5',
            customer_code: 'RN0001',
          },
        ],
      },
      {
        marker: 'failed_login_count = failed_login_count + 1',
        rows: [{ failed_login_count: 1 }],
      },
      {
        marker: 'INSERT INTO audit_logs',
        rows: [],
      },
    ]);

    const service = new PortalService({
      pool,
      authConfig: testAuthConfig,
      logger: silentLogger,
      graceDays: 1,
    });

    await assert.rejects(
      async () => {
        await service.login({
          customerCode: 'RN0001',
          password: 'wrongPassword',
          clientIp: '127.0.0.1',
          userAgent: 'TestAgent',
          requestId: 'req-2',
        });
      },
      (err: any) => err.httpStatus === 401 && err.message.includes('Kode pelanggan atau password salah'),
    );
  });

  it('getGrace menghitung masa tenggang 1 hari dengan benar', async () => {
    const fixedNow = new Date('2026-11-15T10:00:00Z');

    const pool = createFakePool([
      {
        marker: 'AND u.public_id = $1',
        rows: [
          {
            user_id: 10n,
            public_id: 'usr-uuid-1',
            username: 'budi',
            customer_id: 5n,
            customer_code: 'RN0001',
          },
        ],
      },
      {
        marker: 'WHERE c.id = $1',
        rows: [
          {
            customer_id: 5n,
            customer_code: 'RN0001',
            subscription_end_date: new Date('2026-11-14T00:00:00Z'),
            isolate_status: 'normal',
            promise_to_pay_until: null,
          },
        ],
      },
      {
        marker: 'MIN(i.id)',
        rows: [
          {
            invoice_id: 101n,
            invoice_number: 'INV-202611-0001',
            due_date: new Date('2026-11-14T00:00:00Z'),
            outstanding_idr: 150000n,
            open_invoice_count: 1,
          },
        ],
      },
    ]);

    const service = new PortalService({
      pool,
      authConfig: testAuthConfig,
      logger: silentLogger,
      graceDays: 1,
      now: () => fixedNow,
    });

    const grace = await service.getGrace('usr-uuid-1');

    assert.equal(grace.dueDate, '2026-11-14');
    assert.equal(grace.graceUntil, '2026-11-15');
    assert.equal(grace.daysRemaining, 0); // hari ini adalah batas akhir grace
    assert.equal(grace.state, 'grace');
    assert.equal(grace.outstandingIdr, 150000);
    assert.equal(grace.openInvoiceCount, 1);
  });

  it('getGrace mendeteksi overdue jika lewat dari grace period', async () => {
    const fixedNow = new Date('2026-11-16T10:00:00Z');

    const pool = createFakePool([
      {
        marker: 'AND u.public_id = $1',
        rows: [
          {
            user_id: 10n,
            public_id: 'usr-uuid-1',
            customer_id: 5n,
            customer_code: 'RN0001',
          },
        ],
      },
      {
        marker: 'WHERE c.id = $1',
        rows: [
          {
            customer_id: 5n,
            customer_code: 'RN0001',
            subscription_end_date: new Date('2026-11-14T00:00:00Z'),
            isolate_status: 'normal',
            promise_to_pay_until: null,
          },
        ],
      },
      {
        marker: 'MIN(i.id)',
        rows: [
          {
            invoice_id: 101n,
            invoice_number: 'INV-202611-0001',
            due_date: new Date('2026-11-14T00:00:00Z'),
            outstanding_idr: 150000n,
            open_invoice_count: 1,
          },
        ],
      },
    ]);

    const service = new PortalService({
      pool,
      authConfig: testAuthConfig,
      logger: silentLogger,
      graceDays: 1,
      now: () => fixedNow,
    });

    const grace = await service.getGrace('usr-uuid-1');
    assert.equal(grace.daysRemaining, -1);
    assert.equal(grace.state, 'overdue');
  });

});
