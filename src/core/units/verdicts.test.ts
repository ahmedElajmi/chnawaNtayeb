import { describe, expect, it } from 'vitest';

import { convertRequired, type ConversionResult } from './verdicts';

/**
 * Truth tables of the conversion verdicts (lot F2-L1, F2 dossier § 8: "tables de
 * vérité (unités × familles)"). The mechanics behind every `exact` value come from
 * `convertQuantity`/`relateUnits` (single source, `units.ts`) — one test proves the
 * verdict wrapper never drifts from them. `approximate` is reserved for the density
 * conversions (phase 5c.3, chef's supply): the exhaustive sweep proves no rule of
 * this lot can ever emit it.
 */

const units = [
  'g',
  'kg',
  'gr',
  'ml',
  'cl',
  'dl',
  'l',
  'pièce',
  'pièces',
  'botte',
  'bottes',
  'boîte (400 g)',
  'paquet (500g)',
  'c.à.s',
  'c.à.s / bol',
  '',
  'KG',
  ' 100 g',
];

const assertNeverApproximate = (result: ConversionResult, where: string) => {
  // Exhaustive narrowing: if a verdict `approximate` ever slipped in, this throws.
  switch (result.verdict) {
    case 'exact':
    case 'impossible':
      return;
    case 'approximate':
      throw new Error(`approximate conversion emitted where it is reserved: ${where}`);
  }
};

describe('convertRequired — exact conversions', () => {
  it('converts inside the mass family (g ↔ kg ↔ gr)', () => {
    expect(convertRequired(1500, 'g', 'kg')).toEqual({ verdict: 'exact', value: 1.5 });
    expect(convertRequired(2, 'kg', 'g')).toEqual({ verdict: 'exact', value: 2000 });
    expect(convertRequired(500, 'gr', 'g')).toEqual({ verdict: 'exact', value: 500 });
  });

  it('converts inside the volume family (ml ↔ cl ↔ dl ↔ l)', () => {
    expect(convertRequired(2000, 'ml', 'l')).toEqual({ verdict: 'exact', value: 2 });
    expect(convertRequired(1, 'l', 'cl')).toEqual({ verdict: 'exact', value: 100 });
  });

  it('converts variant units carrying their amount in brackets (V12 § 11)', () => {
    expect(convertRequired(2, 'boîte (400 g)', 'g')).toEqual({ verdict: 'exact', value: 800 });
    expect(convertRequired(1, 'paquet (500g)', 'kg')).toEqual({ verdict: 'exact', value: 0.5 });
    expect(convertRequired(400, 'g', 'boîte (400 g)')).toEqual({ verdict: 'exact', value: 1 });
  });

  it('matches the same counted thing, ignoring case, spacing and plurals', () => {
    expect(convertRequired(3, 'pièce', 'pièces')).toEqual({ verdict: 'exact', value: 3 });
    expect(convertRequired(3, 'bottes', 'botte')).toEqual({ verdict: 'exact', value: 3 });
    expect(convertRequired(1, 'KG', 'kg')).toEqual({ verdict: 'exact', value: 1 });
  });

  it('keeps a non-comparable unit unchanged when both sides write it the same way', () => {
    expect(convertRequired(2, 'c.à.s / bol', 'c.à.s / bol')).toEqual({ verdict: 'exact', value: 2 });
  });

  it('rounds like the single conversion mechanics (3 decimals)', () => {
    expect(convertRequired(1, 'g', 'kg')).toEqual({ verdict: 'exact', value: 0.001 });
  });
});

describe('convertRequired — impossible conversions, always explicit', () => {
  it('refuses cross-family conversions (mass ↔ volume)', () => {
    expect(convertRequired(100, 'g', 'ml')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
  });

  it('refuses two different counted things (pièce, botte, boîte…)', () => {
    expect(convertRequired(1, 'pièce', 'botte')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
    expect(convertRequired(1, 'boîte (400 g)', 'pièce')).toEqual({
      verdict: 'impossible',
      reason: 'incompatible-units',
    });
  });

  it('refuses counted ↔ mass without a declared average weight (no standard assumed)', () => {
    expect(convertRequired(2, 'pièce', 'kg')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
  });

  it('refuses "c.à.s" ↔ grammes without a declared density', () => {
    expect(convertRequired(5, 'c.à.s', 'g')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
  });

  it('marks units that cannot be compared at all as unknown-unit', () => {
    expect(convertRequired(1, 'c.à.s / bol', 'g')).toEqual({ verdict: 'impossible', reason: 'unknown-unit' });
    expect(convertRequired(1, '', 'kg')).toEqual({ verdict: 'impossible', reason: 'unknown-unit' });
    expect(convertRequired(1, 'c.à.s / bol', '')).toEqual({ verdict: 'impossible', reason: 'unknown-unit' });
  });

  it('never guesses an unknown unit against a different unknown text', () => {
    expect(convertRequired(1, 'c.à.s / bol', 'bol / c.à.s')).toEqual({
      verdict: 'impossible',
      reason: 'unknown-unit',
    });
  });
});

describe('convertRequired — quantity guards', () => {
  it('refuses non-finite quantities (invalid-quantity), whatever the units', () => {
    expect(convertRequired(Number.NaN, 'g', 'kg')).toEqual({ verdict: 'impossible', reason: 'invalid-quantity' });
    expect(convertRequired(Number.POSITIVE_INFINITY, 'g', 'kg')).toEqual({
      verdict: 'impossible',
      reason: 'invalid-quantity',
    });
    expect(convertRequired(Number.NEGATIVE_INFINITY, 'x', 'x')).toEqual({
      verdict: 'impossible',
      reason: 'invalid-quantity',
    });
  });

  it('converts zero mechanically (0 of a compatible unit is 0 of the other)', () => {
    expect(convertRequired(0, 'g', 'kg')).toEqual({ verdict: 'exact', value: 0 });
    expect(convertRequired(0, 'g', 'ml')).toEqual({ verdict: 'impossible', reason: 'incompatible-units' });
  });

  it('converts negative quantities mechanically — no rule invented, validity is the validators', () => {
    expect(convertRequired(-1500, 'g', 'kg')).toEqual({ verdict: 'exact', value: -1.5 });
  });
});

describe('convertRequired — the verdicts never drift from the single mechanics', () => {
  it('every exact value equals convertQuantity on the whole truth table', async () => {
    const { convertQuantity } = await import('./units');
    for (const from of units) {
      for (const to of units) {
        const result = convertRequired(3.5, from, to);
        assertNeverApproximate(result, `${from} → ${to}`);
        if (result.verdict === 'exact') {
          expect(result.value).toBe(convertQuantity(3.5, from, to));
        } else {
          expect(convertQuantity(3.5, from, to)).toBeNull();
        }
      }
    }
  });

  it('the verdict depends on the units, not on the quantity', () => {
    for (const quantity of [0.001, 1, 999, -5]) {
      expect(convertRequired(quantity, 'g', 'kg')).toMatchObject({ verdict: 'exact' });
      expect(convertRequired(quantity, 'g', 'ml')).toMatchObject({ verdict: 'impossible' });
      expect(convertRequired(quantity, 'pièce', 'botte')).toMatchObject({ verdict: 'impossible' });
    }
  });
});
