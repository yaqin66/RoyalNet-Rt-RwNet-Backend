import { describe, expect, it } from 'vitest';
import { toRateLimit } from './mikrotik.service';

/**
 * `toRateLimit` is the gate between the free-text "Kecepatan (Mbps)" field in
 * the Paket Internet form and RouterOS' strict `/ppp/profile` rate-limit syntax.
 * RouterOS rejects an unknown value with a cryptic error and the profile simply
 * never appears in Winbox — which looks exactly like "the web and the router are
 * not connected". Every admin typo must therefore be caught here.
 */
describe('mikrotik.toRateLimit', () => {
  it('treats a bare number as both directions', () => {
    expect(toRateLimit('20')).toBe('20M');
  });

  it('keeps an explicit rx/tx pair', () => {
    expect(toRateLimit('20M/20M')).toBe('20M/20M');
    expect(toRateLimit('10M/20M')).toBe('10M/20M');
  });

  it('accepts "20M" but rejects "20 Mbps" / "20Mbps" (only k/M/G suffixes are valid)', () => {
    // RouterOS rate-limit syntax has no unit words, only the `k/M/G` suffix.
    // Anything else is rejected so the admin gets a clear validation error in the
    // form instead of a cryptic RouterOS failure during the sync job.
    expect(toRateLimit('20M')).toBe('20M');
    expect(toRateLimit('20 Mbps')).toBeNull();
    expect(toRateLimit('20Mbps')).toBeNull();
  });

  it('preserves k/M/g suffixes and applies them to both sides', () => {
    expect(toRateLimit('512k')).toBe('512k');
    expect(toRateLimit('512k/1M')).toBe('512k/1M');
    expect(toRateLimit('1G')).toBe('1G');
  });

  it('supports decimals and appends M when no unit is given', () => {
    expect(toRateLimit('2.5')).toBe('2.5M');
    expect(toRateLimit('2.5M/2.5M')).toBe('2.5M/2.5M');
  });

  it('normalises a mixed pair where only one side has a unit', () => {
    // "10/20M" -> RouterOS needs a unit on both sides.
    expect(toRateLimit('10/20M')).toBe('10M/20M');
  });

  it('returns null for an empty or whitespace-only value', () => {
    expect(toRateLimit('')).toBeNull();
    expect(toRateLimit('   ')).toBeNull();
  });

  it('returns null for unparseable input instead of passing it through', () => {
    expect(toRateLimit('fast')).toBeNull();
    expect(toRateLimit('20M/')).toBeNull();
    expect(toRateLimit('/20M')).toBeNull();
    expect(toRateLimit('20M/20M/20M')).toBeNull();
    expect(toRateLimit('-20M')).toBeNull();
    expect(toRateLimit('20 Mbit')).toBeNull();
  });

  it('strips internal whitespace before parsing', () => {
    expect(toRateLimit('  20 M / 20 M  ')).toBe('20M/20M');
  });
});
