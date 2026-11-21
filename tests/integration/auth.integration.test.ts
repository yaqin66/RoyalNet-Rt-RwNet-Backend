import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';

import { buildApp } from '../../src/app.js';
import { createLogger } from '../../src/core/logger.js';
import { AuthService } from '../../src/modules/auth/services/AuthService.js';
import { hashPassword } from '../../src/modules/auth/services/passwordService.js';
import type { AuthConfig } from '../../src/modules/auth/config/authConfig.js';

const DATABASE_URL = process.env['TEST_DATABASE_URL'];
const shouldSkip = DATABASE_URL === undefined || DATABASE_URL === '';
const USERNAME = 'it_auth_royalnet';
const PASSWORD = 'integration-password-123';

const config: AuthConfig = {
  jwtSecret: 'integration-test-secret-key-32-characters',
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 3600,
  cookieName: 'royalnet_rt',
  cookieSecure: false,
  cookieSameSite: 'strict',
  cookiePath: '/auth',
  maxFailedLogins: 3,
  lockMinutes: 5,
};

describe('Auth integration (requires TEST_DATABASE_URL)', { skip: shouldSkip }, () => {
  let pool: Pool;
  let app: FastifyInstance;
  let userId: string;

  before(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);

    const passwordHash = await hashPassword(PASSWORD);
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO users (username, email, password_hash, full_name, user_role, staff_role_code)
       VALUES ($1, $2, $3, $4, 'staff', 'technician')
       RETURNING id::text AS id`,
      [USERNAME, `${USERNAME}@test.invalid`, passwordHash, 'Auth Integration User'],
    );
    userId = inserted.rows[0]!.id;

    const logger = createLogger({ level: 'fatal', sink: () => undefined });
    const service = new AuthService({ pool, config, logger });
    app = buildApp({ logger, pool, auth: { service, config } });
    await app.ready();
  });

  after(async () => {
    if (app !== undefined) await app.close();
    if (pool !== undefined) {
      await pool.query('DELETE FROM users WHERE username = $1', [USERNAME]);
      await pool.end();
    }
  });

  function cookieOf(header: string | string[] | undefined): string {
    const value = Array.isArray(header) ? header[0] : header;
    assert.ok(value);
    return value.split(';')[0]!;
  }

  it('login sukses: access token di JSON, refresh token httpOnly cookie', async () => {
    const response = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: USERNAME, password: PASSWORD },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      accessToken: string;
      user: { username: string; roleCode: string };
    };
    assert.ok(body.accessToken.length > 20);
    assert.equal(body.user.username, USERNAME);
    assert.equal(body.user.roleCode, 'technician');
    assert.ok(!response.body.includes('refreshToken'));
    const cookie = String(response.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=strict/i);
    assert.match(cookie, /royalnet_rt=/);
  });

  it('password salah dan user tidak ada menghasilkan respons identik', async () => {
    const wrongPassword = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: USERNAME, password: 'wrong-password' },
    });
    const unknownUser = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: 'no_such_user', password: 'wrong-password' },
    });
    assert.equal(wrongPassword.statusCode, 401);
    assert.deepEqual(wrongPassword.json(), unknownUser.json());
  });

  it('/auth/me menolak tanpa token dan menerima token valid', async () => {
    const denied = await app.inject({ method: 'GET', url: '/auth/me' });
    assert.equal(denied.statusCode, 401);

    const login = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: USERNAME, password: PASSWORD },
    });
    const { accessToken } = login.json() as { accessToken: string };
    const me = await app.inject({
      method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(me.statusCode, 200);
    assert.equal((me.json() as { user: { username: string } }).user.username, USERNAME);
  });

  it('refresh merotasi cookie; reuse token lama mencabut seluruh sesi', async () => {
    // User terpisah: reuse-detection mencabut SEMUA sesi user ini, jadi tidak
    // boleh berbagi user dengan test lain (isolasi test).
    const isolationUser = 'it_auth_isolation';
    await pool.query('DELETE FROM users WHERE username = $1', [isolationUser]);
    await pool.query(
      `INSERT INTO users (username, password_hash, full_name, user_role, staff_role_code)
       VALUES ($1, $2, $3, 'staff', 'technician')`,
      [isolationUser, await hashPassword(PASSWORD), 'Isolation User'],
    );

    const login = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: isolationUser, password: PASSWORD },
    });
    assert.equal(login.statusCode, 200);
    const oldCookie = cookieOf(login.headers['set-cookie']);

    const refreshed = await app.inject({
      method: 'POST', url: '/auth/refresh', headers: { cookie: oldCookie },
    });
    assert.equal(refreshed.statusCode, 200);
    const newCookie = cookieOf(refreshed.headers['set-cookie']);
    assert.notEqual(newCookie, oldCookie, 'refresh token harus berganti');

    // Replay token lama -> 401 + semua sesi user dicabut.
    const replay = await app.inject({
      method: 'POST', url: '/auth/refresh', headers: { cookie: oldCookie },
    });
    assert.equal(replay.statusCode, 401);

    const newReplay = await app.inject({
      method: 'POST', url: '/auth/refresh', headers: { cookie: newCookie },
    });
    assert.equal(newReplay.statusCode, 401, 'semua sesi harus dicabut saat reuse terdeteksi');

    await pool.query('DELETE FROM users WHERE username = $1', [isolationUser]);
  });

  it('logout mencabut refresh token', async () => {
    const login = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: USERNAME, password: PASSWORD },
    });
    const cookie = cookieOf(login.headers['set-cookie']);
    const logout = await app.inject({
      method: 'POST', url: '/auth/logout', headers: { cookie },
    });
    assert.equal(logout.statusCode, 204);
    const refresh = await app.inject({
      method: 'POST', url: '/auth/refresh', headers: { cookie },
    });
    assert.equal(refresh.statusCode, 401);
  });

  it('audit login tercatat & refresh token disimpan sebagai hash', async () => {
    const login = await app.inject({
      method: 'POST', url: '/auth/login', payload: { username: USERNAME, password: PASSWORD },
    });
    const rawToken = cookieOf(login.headers['set-cookie']).split('=')[1]!;

    const audit = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM audit_logs
        WHERE actor_user_id = $1::bigint AND action = 'auth.login_succeeded'`,
      [userId],
    );
    assert.ok(Number(audit.rows[0]!.count) >= 1);

    const tokens = await pool.query<{ token_hash: string }>(
      `SELECT token_hash FROM refresh_tokens
        WHERE user_id = $1::bigint ORDER BY id DESC LIMIT 1`,
      [userId],
    );
    assert.equal(tokens.rows[0]!.token_hash.length, 64);
    assert.notEqual(tokens.rows[0]!.token_hash, rawToken);
  });
});
