import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { env } from '../config/env';
import { signAdminToken, signClientToken, verifyToken } from './jwt';

/**
 * JWT helpers. The `type` discriminator is what keeps an admin token from being
 * accepted by a client-only route (and vice versa), so it is asserted
 * explicitly — dropping it would be a privilege-escalation bug.
 */

const adminInput = {
  sub: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin Satu',
  role: 'SUPER_ADMIN' as const,
};

const clientInput = {
  sub: 'cust-1',
  pppoeUsername: 'budi01',
};

describe('signAdminToken', () => {
  it('returns a verifiable token carrying the admin payload', () => {
    const token = signAdminToken(adminInput);
    const decoded = verifyToken(token);
    expect(decoded).toMatchObject({
      sub: 'admin-1',
      email: 'admin@example.com',
      name: 'Admin Satu',
      role: 'SUPER_ADMIN',
      type: 'admin',
    });
  });

  it('stamps type=admin so a client token can be told apart', () => {
    const decoded = jwt.verify(signAdminToken(adminInput), env.JWT_SECRET) as { type: string };
    expect(decoded.type).toBe('admin');
  });

  it('sets an expiry so tokens cannot live forever', () => {
    const decoded = jwt.verify(signAdminToken(adminInput), env.JWT_SECRET) as { exp?: number };
    expect(decoded.exp).toBeTypeOf('number');
    expect(decoded.exp! * 1000).toBeGreaterThan(Date.now());
  });

  it('produces a different token for a different subject', () => {
    expect(signAdminToken({ ...adminInput, sub: 'admin-2' })).not.toBe(
      signAdminToken(adminInput),
    );
  });
});

describe('signClientToken', () => {
  it('returns a verifiable token carrying the client payload', () => {
    expect(verifyToken(signClientToken(clientInput))).toMatchObject({
      sub: 'cust-1',
      pppoeUsername: 'budi01',
      type: 'client',
    });
  });

  it('uses a longer expiry than the admin token', () => {
    const clientExp = (
      jwt.verify(signClientToken(clientInput), env.JWT_SECRET) as { exp: number }
    ).exp;
    const adminExp = (
      jwt.verify(signAdminToken(adminInput), env.JWT_SECRET) as { exp: number }
    ).exp;
    expect(clientExp).toBeGreaterThan(adminExp);
  });
});

describe('verifyToken', () => {
  it('rejects a token signed with a different secret', () => {
    const forged = jwt.sign({ ...adminInput, type: 'admin' }, 'some-other-secret-value');
    expect(() => verifyToken(forged)).toThrow();
  });

  it('rejects an expired token', () => {
    const expired = jwt.sign({ ...adminInput, type: 'admin' }, env.JWT_SECRET, {
      expiresIn: -10,
    });
    expect(() => verifyToken(expired)).toThrow(/jwt expired/);
  });

  it('rejects a malformed token', () => {
    expect(() => verifyToken('not-a-jwt')).toThrow();
  });

  it('rejects an empty string', () => {
    expect(() => verifyToken('')).toThrow();
  });

  it('does not accept a token signed with the algorithm "none"', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ ...adminInput, type: 'admin' })).toString(
      'base64url',
    );
    expect(() => verifyToken(`${header}.${body}.`)).toThrow();
  });
});
