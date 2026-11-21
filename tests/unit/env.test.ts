import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeEnv, loadEnv, redactUrl } from '../../src/config/env.js';
import { AppError } from '../../src/core/errors/AppError.js';
import { ERROR_CODES } from '../../src/core/errors/errorCodes.js';

const VALID = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://user:secret@127.0.0.1:5432/royalnet_test',
  BUSINESS_TIMEZONE: 'Asia/Jakarta',
  JWT_SECRET: 'test-secret-key-minimal-32-characters-long',
};

describe('loadEnv', () => {
  it('menerima konfigurasi valid dan memakai default', () => {
    const env = loadEnv(VALID);
    assert.equal(env.NODE_ENV, 'test');
    assert.equal(env.PORT, 3000);
    assert.equal(env.DB_POOL_MAX, 20);
    assert.equal(env.REDIS_URL, undefined);
    assert.equal(env.QUEUE_PREFIX, 'royalnet');
    assert.ok(Object.isFrozen(env));
  });

  it('menolak bila variabel wajib hilang (pesan hanya nama variabel)', () => {
    assert.throws(
      () => loadEnv({}),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, ERROR_CODES.ENV_INVALID);
        const problems = (error.details?.['problems'] ?? []) as string[];
        assert.ok(problems.some((p) => p.includes('NODE_ENV')));
        assert.ok(problems.some((p) => p.includes('DATABASE_URL')));
        assert.ok(problems.some((p) => p.includes('BUSINESS_TIMEZONE')));
        return true;
      },
    );
  });

  it('menolak JWT_SECRET yang terlalu pendek (Fase 2)', () => {
    assert.throws(
      () => loadEnv({ ...VALID, JWT_SECRET: 'pendek' }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        const problems = (error.details?.['problems'] ?? []) as string[];
        assert.ok(problems.some((p) => p.includes('JWT_SECRET')));
        return true;
      },
    );
  });

  it('menolak JWT_SECRET kosong (Fase 2)', () => {
    assert.throws(
      () => loadEnv({ ...VALID, JWT_SECRET: '' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('memuat konfigurasi auth dengan default aman', () => {
    const env = loadEnv(VALID);
    assert.equal(env.auth.accessTokenTtlSeconds, 900);
    assert.equal(env.auth.cookieName, 'royalnet_rt');
    assert.equal(env.auth.cookieSameSite, 'strict');
    assert.equal(env.auth.cookiePath, '/auth');
    // NODE_ENV=test bukan production -> cookie tidak wajib Secure (agar dev jalan)
    assert.equal(env.auth.cookieSecure, false);
  });

  it('memaksa cookie Secure di produksi', () => {
    const env = loadEnv({ ...VALID, NODE_ENV: 'production' });
    assert.equal(env.auth.cookieSecure, true);
  });

  it('menolak DATABASE_URL yang bukan postgres', () => {
    assert.throws(
      () => loadEnv({ ...VALID, DATABASE_URL: 'mysql://user:pass@localhost/db' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('menolak DATABASE_URL tanpa nama database', () => {
    assert.throws(
      () => loadEnv({ ...VALID, DATABASE_URL: 'postgres://user:pass@localhost:5432/' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('menolak PORT di luar rentang', () => {
    assert.throws(
      () => loadEnv({ ...VALID, PORT: '70000' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('menolak DB_POOL_MAX > 20', () => {
    assert.throws(
      () => loadEnv({ ...VALID, DB_POOL_MAX: '50' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('menolak LOG_LEVEL tak dikenal', () => {
    assert.throws(
      () => loadEnv({ ...VALID, LOG_LEVEL: 'verbose' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('menolak timezone tidak valid', () => {
    assert.throws(
      () => loadEnv({ ...VALID, BUSINESS_TIMEZONE: 'Mars/Olympus' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });

  it('memvalidasi CORS_ALLOWED_ORIGINS', () => {
    const devEnv = loadEnv({ ...VALID, NODE_ENV: 'development' });
    assert.deepEqual(devEnv.CORS_ALLOWED_ORIGINS, ['http://localhost:5173', 'http://127.0.0.1:5173']);

    const customEnv = loadEnv({
      ...VALID,
      CORS_ALLOWED_ORIGINS: 'https://panel.royalnet.id, https://admin.royalnet.id/',
    });
    assert.deepEqual(customEnv.CORS_ALLOWED_ORIGINS, [
      'https://panel.royalnet.id',
      'https://admin.royalnet.id',
    ]);

    assert.throws(
      () => loadEnv({ ...VALID, CORS_ALLOWED_ORIGINS: 'invalid-origin' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );

    assert.throws(
      () => loadEnv({ ...VALID, CORS_ALLOWED_ORIGINS: 'https://*' }),
      (error: unknown) => error instanceof AppError && error.code === ERROR_CODES.ENV_INVALID,
    );
  });
});

describe('redactUrl / describeEnv', () => {
  it('menyensor username & password', () => {
    const redacted = redactUrl('postgres://user:secret@127.0.0.1:5432/royalnet');
    assert.ok(!redacted.includes('secret'), 'password tidak boleh muncul');
    assert.ok(!redacted.includes('user'), 'username tidak boleh muncul');
    assert.ok(redacted.includes('****'));
  });

  it('describeEnv tidak membocorkan kredensial', () => {
    const env = loadEnv(VALID);
    const described = describeEnv(env);
    const serialized = JSON.stringify(described);
    assert.ok(!serialized.includes('secret'));
    assert.ok(!serialized.includes('user:'));
    assert.equal(described['REDIS_URL'], '<not set>');
  });

  it('URL rusak tidak melempar', () => {
    assert.equal(redactUrl('bukan-url'), '<unparseable-url>');
  });
});
