import { describe, expect, it } from 'vitest';

import { createConversionTable } from './conversionTable';
import { convertRequired } from './verdicts';

/**
 * Memoized conversions (V12 § 12 step 2, F2 dossier § 5/§ 7): same contract as
 * `convertRequired`, computed once per unit pair. The cache keys are lookup-normalized
 * unit texts and JSON arrays of those keys — stable and collision-free; the quantity
 * never enters the caches.
 */

describe('createConversionTable — same contract as convertRequired', () => {
  it('returns identical verdicts for the whole truth table', () => {
    const table = createConversionTable();
    const units = ['g', 'kg', 'ml', 'l', 'pièce', 'botte', 'boîte (400 g)', 'c.à.s', 'c.à.s / bol', ''];
    for (const from of units) {
      for (const to of units) {
        expect(table.convertRequired(2.5, from, to)).toEqual(convertRequired(2.5, from, to));
      }
    }
  });

  it('guards non-finite quantities like convertRequired', () => {
    const table = createConversionTable();
    expect(table.convertRequired(Number.NaN, 'g', 'kg')).toEqual({
      verdict: 'impossible',
      reason: 'invalid-quantity',
    });
  });
});

describe('createConversionTable — memoization', () => {
  it('resolves each distinct pair once and reuses it', () => {
    const table = createConversionTable();
    expect(table.convertRequired(1, 'g', 'kg')).toEqual({ verdict: 'exact', value: 0.001 });
    expect(table.convertRequired(2500, 'g', 'kg')).toEqual({ verdict: 'exact', value: 2.5 });
    expect(table.convertRequired(1, 'g', 'ml')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
    expect(table.size()).toBe(2);
  });

  it('shares one entry across case and spacing variants of the same units', () => {
    const table = createConversionTable();
    expect(table.convertRequired(1, 'KG', 'g')).toEqual({ verdict: 'exact', value: 1000 });
    expect(table.convertRequired(1, ' kg ', 'G')).toEqual({ verdict: 'exact', value: 1000 });
    expect(table.size()).toBe(1);
  });

  it('caches impossible verdicts too (one entry, same reason)', () => {
    const table = createConversionTable();
    expect(table.convertRequired(1, 'pièce', 'botte')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
    expect(table.convertRequired(7, 'pièce', 'botte')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
    expect(table.size()).toBe(1);
  });

  it('a non-finite quantity never poisons a cached pair', () => {
    const table = createConversionTable();
    expect(table.convertRequired(Number.NaN, 'g', 'kg')).toEqual({
      verdict: 'impossible',
      reason: 'invalid-quantity',
    });
    expect(table.convertRequired(1000, 'g', 'kg')).toEqual({ verdict: 'exact', value: 1 });
    expect(table.size()).toBe(1);
  });

  it('two tables are independent (no shared state)', () => {
    const a = createConversionTable();
    const b = createConversionTable();
    a.convertRequired(1, 'g', 'kg');
    expect(b.size()).toBe(0);
    expect(b.convertRequired(1, 'g', 'kg')).toEqual({ verdict: 'exact', value: 0.001 });
    expect(b.size()).toBe(1);
  });
});

describe('createConversionTable — key stability and absence of collision', () => {
  it('labels containing "|", spaces and brackets never collide', () => {
    const table = createConversionTable();
    // The pairs ("x|y" → "g") and ("x" → "y|g") would collide on a naive "from|to"
    // key. Every "x…" text parses as its own counted thing, so both pairs are two
    // different counted things (incompatible) — distinct entries, never mixed up.
    expect(table.convertRequired(1, 'x|y', 'g')).toEqual({
      verdict: 'impossible',
      reason: 'incompatible-units',
    });
    expect(table.convertRequired(1, 'x', 'y|g')).toEqual({
      verdict: 'impossible',
      reason: 'incompatible-units',
    });
    // A pair that cannot be compared at all ("/") stays a distinct entry with its own
    // reason: three pairs, three entries, no cross-contamination.
    expect(table.convertRequired(1, 'c.à.s / bol', 'g')).toEqual({
      verdict: 'impossible',
      reason: 'unknown-unit',
    });
    expect(table.size()).toBe(3);
  });

  it('distinct compound units keep distinct cache entries', () => {
    const table = createConversionTable();
    expect(table.convertRequired(2, 'boîte (400 g)', 'g')).toEqual({ verdict: 'exact', value: 800 });
    expect(table.convertRequired(2, 'paquet (500g)', 'g')).toEqual({ verdict: 'exact', value: 1000 });
    expect(table.size()).toBe(2);
  });

  it('repeated calls are stable (same input, same result object shape)', () => {
    const table = createConversionTable();
    const first = table.convertRequired(3, 'kg', 'g');
    const second = table.convertRequired(3, 'kg', 'g');
    expect(second).toEqual(first);
  });
});
