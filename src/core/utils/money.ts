/**
 * Utility perhitungan uang & pembulatan rupiah terpusat (.clinerules §4).
 * ---------------------------------------------------------------------------
 * ATURAN:
 *  - Uang SELALU BIGINT rupiah utuh.
 *  - Pembulatan WAJIB Math.round (bukan toFixed string atau Math.floor).
 */

export function calculatePpn(subtotalIdr: bigint, taxRatePercent: number): bigint {
  if (taxRatePercent <= 0) return 0n;
  const rate = taxRatePercent / 100;
  return BigInt(Math.round(Number(subtotalIdr) * rate));
}

export function calculateTotal(subtotalIdr: bigint, ppnIdr: bigint, discountIdr = 0n): bigint {
  const total = subtotalIdr + ppnIdr - discountIdr;
  return total < 0n ? 0n : total;
}
