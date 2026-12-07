import { describe, expect, it } from 'vitest';
import { comparePassword, hashPassword } from './password';

describe('password hashing', () => {
  it('produces a bcrypt hash, never the plaintext', async () => {
    const hash = await hashPassword('S3cret-Pass!');

    expect(hash).not.toBe('S3cret-Pass!');
    expect(hash).toMatch(/^\$2[aby]\$\d{2}\$/);
    // bcryptjs uses 10 rounds in this codebase.
    expect(hash.startsWith('$2a$10$') || hash.startsWith('$2b$10$')).toBe(true);
  });

  it('salts each hash so identical passwords never collide', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same-password'),
      hashPassword('same-password'),
    ]);

    expect(a).not.toBe(b);
  });

  it('verifies a correct password against its hash', async () => {
    const hash = await hashPassword('correct-horse');

    await expect(comparePassword('correct-horse', hash)).resolves.toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('correct-horse');

    await expect(comparePassword('wrong-horse', hash)).resolves.toBe(false);
  });

  it('is case sensitive', async () => {
    const hash = await hashPassword('CaseSensitive');

    await expect(comparePassword('casesensitive', hash)).resolves.toBe(false);
  });

  it('handles empty and unicode passwords without throwing', async () => {
    const emptyHash = await hashPassword('');
    const unicodeHash = await hashPassword('kata-sandi-ñü-🔐');

    await expect(comparePassword('', emptyHash)).resolves.toBe(true);
    await expect(comparePassword('kata-sandi-ñü-🔐', unicodeHash)).resolves.toBe(true);
  });

  it("accepts passwords longer than bcrypt's 72-byte window", async () => {
    const long = 'x'.repeat(100);
    const hash = await hashPassword(long);

    await expect(comparePassword(long, hash)).resolves.toBe(true);
  });
});
