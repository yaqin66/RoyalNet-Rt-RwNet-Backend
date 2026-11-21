import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { signJwt, verifyJwt } from '../../src/modules/auth/services/jwtService.js';
import { AppError } from '../../src/core/errors/AppError.js';

const SECRET = 'unit-test-secret-key-32-characters-min';
const NOW = 1_800_000_000;

function makeToken(overrides?: Partial<Parameters<typeof signJwt>[0]>, ttl = 900): string {
  return signJwt(
    {
      sub: '11111111-2222-3333-4444-555555555555',
      role: 'staff',
      perms: ['customer:read'],
      jti: 'jti-1',
      ...overrides,
    },
    SECRET,
    ttl,
    NOW,
  );
}

describe('jwtService (HS256)', () => {
  it('sign lalu verify mengembalikan payload', () => {
    const payload = verifyJwt(makeToken(), SECRET, NOW + 10);
    assert.equal(payload.sub, '11111111-2222-3333-4444-555555555555');
    assert.equal(payload.role, 'staff');
    assert.deepEqual(payload.perms, ['customer:read']);
    assert.equal(payload.exp, NOW + 900);
  });

  it('menolak signature dari secret lain', () => {
    assert.throws(
      () => verifyJwt(makeToken(), 'secret-yang-berbeda-32-karakter-ok', NOW),
      (error: unknown) => error instanceof AppError && error.httpStatus === 401,
    );
  });

  it('menolak token kedaluwarsa', () => {
    assert.throws(
      () => verifyJwt(makeToken(undefined, 60), SECRET, NOW + 3600),
      (error: unknown) => error instanceof AppError && error.httpStatus === 401,
    );
  });

  it('menolak manipulated payload (signature tidak cocok)', () => {
    const token = makeToken();
    const [header, , signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: 'evil', role: 'staff', perms: ['*'], jti: 'x', iat: NOW, exp: NOW + 900 }),
    ).toString('base64url');
    assert.throws(
      () => verifyJwt(`${header}.${forgedPayload}.${signature}`, SECRET, NOW),
      (error: unknown) => error instanceof AppError,
    );
  });

  it('menolak alg:none (algorithm confusion)', () => {
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: 'x', role: 'staff', perms: [], jti: 'j', iat: NOW, exp: NOW + 900 }),
    ).toString('base64url');
    assert.throws(
      () => verifyJwt(`${noneHeader}.${payload}.`, SECRET, NOW),
      (error: unknown) => error instanceof AppError,
    );
  });

  it('menolak token tanpa 3 bagian', () => {
    assert.throws(() => verifyJwt('abc.def', SECRET, NOW), (e: unknown) => e instanceof AppError);
    assert.throws(() => verifyJwt('', SECRET, NOW), (e: unknown) => e instanceof AppError);
  });

  it('menolak payload tanpa klaim wajib', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'x' })).toString('base64url');
    assert.throws(
      () => verifyJwt(`${header}.${payload}.fakesig`, SECRET, NOW),
      (e: unknown) => e instanceof AppError,
    );
  });
});
