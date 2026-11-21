import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hashPassword, verifyPassword } from '../../src/modules/auth/services/passwordService.js';

describe('passwordService (scrypt)', () => {
  it('hash tidak pernah menyimpan password mentah', async () => {
    const stored = await hashPassword('rahasia-sekali');
    assert.ok(stored.startsWith('$scrypt$'));
    assert.ok(!stored.includes('rahasia-sekali'));
  });

  it('dua hash untuk password sama berbeda (salt acak)', async () => {
    const a = await hashPassword('password-sama-123');
    const b = await hashPassword('password-sama-123');
    assert.notEqual(a, b);
  });

  it('verifikasi benar untuk password cocok', async () => {
    const stored = await hashPassword('benar-benar-rahasia');
    assert.equal(await verifyPassword('benar-benar-rahasia', stored), true);
  });

  it('verifikasi gagal untuk password salah', async () => {
    const stored = await hashPassword('benar-benar-rahasia');
    assert.equal(await verifyPassword('salah', stored), false);
  });

  it('menolak password < 8 karakter', async () => {
    await assert.rejects(hashPassword('pendek'), (error: unknown) => {
      assert.ok(error instanceof Error);
      return true;
    });
  });

  it('hash rusak/tidak dikenal mengembalikan false (tidak melempar)', async () => {
    assert.equal(await verifyPassword('apa pun', 'bukan-hash'), false);
    assert.equal(await verifyPassword('apa pun', ''), false);
    assert.equal(await verifyPassword('apa pun', '$md5$abc'), false);
    assert.equal(await verifyPassword('apa pun', '$scrypt$999999999$8$1$aa$bb'), false);
  });

  it('password dengan karakter unicode didukung', async () => {
    const stored = await hashPassword('kata-sandi-ñü-日本語');
    assert.equal(await verifyPassword('kata-sandi-ñü-日本語', stored), true);
    assert.equal(await verifyPassword('kata-sandi-ñü-日本語x', stored), false);
  });
});
