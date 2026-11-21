import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../../src/app.js';
import type { QueryablePool } from '../../src/core/database/pool.js';
import { createLogger } from '../../src/core/logger.js';

/** Logger yang tidak menulis ke stdout saat test. */
function silentLogger() {
  return createLogger({ level: 'fatal', sink: () => undefined });
}

type FakePool = Pick<QueryablePool, 'query'>;

/** Fake pool minimal: hanya `query` yang dipakai HealthController. */
function fakePool(impl: () => Promise<{ rows: unknown[]; rowCount: number | null }>): FakePool {
  const query = (() => impl()) as unknown as QueryablePool['query'];
  return { query };
}

describe('GET /health/live', () => {
  let app: FastifyInstance;

  before(async () => {
    app = buildApp({
      logger: silentLogger(),
      pool: fakePool(async () => ({ rows: [{ '?column?': 1 }], rowCount: 1 })),
    });
    await app.ready();
  });

  after(async () => {
    await app.close();
  });

  it('mengembalikan 200 tanpa menyentuh database', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    assert.equal(response.statusCode, 200);
    const body = response.json() as { status: string; uptimeSeconds: number };
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.uptimeSeconds, 'number');
  });

  it('mengembalikan header x-request-id', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    assert.ok(response.headers['x-request-id']);
  });

  it('meneruskan request id dari klien bila formatnya aman', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'test-req-123' },
    });
    assert.equal(response.headers['x-request-id'], 'test-req-123');
  });

  it('mengganti request id yang berformat aneh', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'bad id with spaces!!' },
    });
    assert.notEqual(response.headers['x-request-id'], 'bad id with spaces!!');
  });
});

describe('GET /health/ready', () => {
  it('200 saat database up', async () => {
    const app = buildApp({
      logger: silentLogger(),
      pool: fakePool(async () => ({ rows: [{ ok: 1 }], rowCount: 1 })),
    });
    await app.ready();

    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: 'ready', checks: { database: 'up' } });

    await app.close();
  });

  it('503 dengan alasan saat database down', async () => {
    const app = buildApp({
      logger: silentLogger(),
      pool: fakePool(async () => {
        throw new Error('connection refused');
      }),
    });
    await app.ready();

    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 503);
    const body = response.json() as { status: string; checks: { database: string }; reason: string };
    assert.equal(body.status, 'not_ready');
    assert.equal(body.checks.database, 'down');
    assert.ok(body.reason.includes('connection refused'));

    await app.close();
  });

  it('503 saat query menggantung melewati timeout', async () => {
    const app = buildApp({
      logger: silentLogger(),
      pool: fakePool(() => new Promise(() => undefined)), // tidak pernah resolve
      readinessTimeoutMs: 50,
    });
    await app.ready();

    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(response.statusCode, 503);
    const body = response.json() as { reason: string };
    assert.ok(body.reason.includes('timeout'));

    await app.close();
  });
});

describe('error handling terpusat', () => {
  let app: FastifyInstance;

  before(async () => {
    app = buildApp({
      logger: silentLogger(),
      pool: fakePool(async () => ({ rows: [], rowCount: 0 })),
    });
    await app.ready();
  });

  after(async () => {
    await app.close();
  });

  it('404 dengan bentuk { error: { code, message } }', async () => {
    const response = await app.inject({ method: 'GET', url: '/tidak-ada' });
    assert.equal(response.statusCode, 404);
    const body = response.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'E_NOT_FOUND');
    assert.equal(typeof body.error.message, 'string');
  });

  it('tidak membocorkan stack trace ke response', async () => {
    const response = await app.inject({ method: 'GET', url: '/tidak-ada' });
    const raw = response.body;
    assert.ok(!raw.includes('at '), 'stack trace tidak boleh muncul');
    assert.ok(!raw.includes('node_modules'));
  });
});
