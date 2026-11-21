import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculatePpn, calculateTotal } from '../../src/core/utils/money.js';

describe('money utility (.clinerules §4)', () => {
  it('calculatePpn membulatkan rupiah dengan Math.round secara tepat', () => {
    // 100.000 * 11% = 11.000
    assert.equal(calculatePpn(100_000n, 11), 11_000n);

    // 96.774 * 11% = 10645.14 -> 10.645
    assert.equal(calculatePpn(96_774n, 11), 10_645n);

    // 150.455 * 11% = 16550.05 -> 16.550
    assert.equal(calculatePpn(150_455n, 11), 16_550n);

    // Tarif 0% menghasilkan 0
    assert.equal(calculatePpn(200_000n, 0), 0n);
  });

  it('calculateTotal menjumlahkan subtotal + ppn - diskon', () => {
    const subtotal = 100_000n;
    const ppn = 11_000n;
    const discount = 10_000n;

    assert.equal(calculateTotal(subtotal, ppn), 111_000n);
    assert.equal(calculateTotal(subtotal, ppn, discount), 101_000n);

    // Total tidak pernah negatif
    assert.equal(calculateTotal(10_000n, 1_100n, 50_000n), 0n);
  });
});
