import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  verifyMidtransSignature,
} from '../../src/utils/crypto';

/**
 * These helpers protect the two most sensitive values in the app: router
 * passwords / PPPoE passwords at rest, and the authenticity of Midtrans
 * webhooks. A regression here is a security incident, not a bug.
 */
describe('crypto.encryptSecret / decryptSecret', () => {
  it('round-trips a plaintext secret', () => {
    const plain = 'SuperSecret-Router-Password-123!';
    expect(decryptSecret(encryptSecret(plain))).toBe(plain);
  });

  it('round-trips an empty string and unicode', () => {
    expect(decryptSecret(encryptSecret(''))).toBe('');
    expect(decryptSecret(encryptSecret('kata-sandi-île-de-France'))).toBe(
      'kata-sandi-île-de-France',
    );
  });

  it('produces the documented iv:authTag:ciphertext format', () => {
    const parts = encryptSecret('abc').split(':');
    expect(parts).toHaveLength(3);
    // 12-byte IV and 16-byte GCM auth tag, hex encoded.
    expect(parts[0]).toMatch(/^[0-9a-f]{24}$/);
    expect(parts[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[2]).toMatch(/^[0-9a-f]+$/);
  });

  it('uses a fresh IV per call so equal inputs never produce equal ciphertext', () => {
    const a = encryptSecret('same-value');
    const b = encryptSecret('same-value');
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe('same-value');
    expect(decryptSecret(b)).toBe('same-value');
  });

  it('throws on a malformed payload instead of returning garbage', () => {
    expect(() => decryptSecret('not-a-valid-payload')).toThrow(/Invalid encrypted payload format/);
    expect(() => decryptSecret('aa:bb')).toThrow(/Invalid encrypted payload format/);
  });

  it('rejects a tampered auth tag (GCM integrity guarantee)', () => {
    const [iv, tag, data] = encryptSecret('router-pass').split(':') as [string, string, string];
    const flippedTag = tag.replace(/^./, tag[0] === '0' ? '1' : '0');
    expect(() => decryptSecret(`${iv}:${flippedTag}:${data}`)).toThrow();
  });

  it('rejects tampered ciphertext', () => {
    const [iv, tag, data] = encryptSecret('router-pass').split(':') as [string, string, string];
    const flippedData = data.replace(/^./, data[0] === '0' ? '1' : '0');
    expect(() => decryptSecret(`${iv}:${tag}:${flippedData}`)).toThrow();
  });
});

describe('crypto.maskSecret', () => {
  it('never returns the full secret for long values', () => {
    const masked = maskSecret('1234567890');
    expect(masked.startsWith('123')).toBe(true);
    expect(masked).not.toContain('4567890');
    expect(masked).toMatch(/^123\*{4,}$/);
  });

  it('fully masks values at or below the visible length', () => {
    expect(maskSecret('abc', 3)).toBe('***');
    expect(maskSecret('ab', 3)).toBe('**');
  });

  it('returns an empty string for an empty input', () => {
    expect(maskSecret('')).toBe('');
  });

  it('always leaves at least four asterisks so the length is not revealed', () => {
    // `abcd` with visible=3 would otherwise leave a single '*' and leak that the
    // secret is exactly 4 characters long.
    expect(maskSecret('abcd', 3)).toBe('abc****');
    expect(maskSecret('12345', 3)).toBe('123****');
  });
});

describe('crypto.verifyMidtransSignature', () => {
  const serverKey = 'test-midtrans-server-key';

  /** Mirror of the production formula so the expected value is derived, not copied. */
  const sign = (orderId: string, statusCode: string, grossAmount: string) =>
    crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
      .digest('hex');

  it('accepts a correctly signed webhook', () => {
    const orderId = 'INV-202601-0001';
    const statusCode = '200';
    const grossAmount = '250000.00';
    expect(
      verifyMidtransSignature({
        orderId,
        statusCode,
        grossAmount,
        signatureKey: sign(orderId, statusCode, grossAmount),
      }),
    ).toBe(true);
  });

  it('rejects a signature computed for a different amount', () => {
    const orderId = 'INV-202601-0001';
    expect(
      verifyMidtransSignature({
        orderId,
        statusCode: '200',
        grossAmount: '250000.00',
        signatureKey: sign(orderId, '200', '1000.00'),
      }),
    ).toBe(false);
  });

  it('rejects a wrong server key', () => {
    const bad = crypto
      .createHash('sha512')
      .update('INV-1' + '200' + '1000.00' + 'wrong-server-key')
      .digest('hex');
    expect(
      verifyMidtransSignature({
        orderId: 'INV-1',
        statusCode: '200',
        grossAmount: '1000.00',
        signatureKey: bad,
      }),
    ).toBe(false);
  });

  it('rejects a missing or malformed signature without throwing', () => {
    expect(
      verifyMidtransSignature({
        orderId: 'INV-1',
        statusCode: '200',
        grossAmount: '1000.00',
        signatureKey: '',
      }),
    ).toBe(false);
    // 'zz' is not valid hex -> Buffer.from gives an empty buffer, not a crash.
    expect(
      verifyMidtransSignature({
        orderId: 'INV-1',
        statusCode: '200',
        grossAmount: '1000.00',
        signatureKey: 'zz',
      }),
    ).toBe(false);
  });

  it('rejects a truncated signature (length mismatch is checked first)', () => {
    const orderId = 'INV-1';
    const full = sign(orderId, '200', '1000.00');
    expect(
      verifyMidtransSignature({
        orderId,
        statusCode: '200',
        grossAmount: '1000.00',
        signatureKey: full.slice(0, 64),
      }),
    ).toBe(false);
  });
});
