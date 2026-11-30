/**
 * CT-A3 contract tests — ingredient-aware conversion service (lot F2, execution
 * dossier § 3). Cross-tests of the two lanes: the service (voie A) runs against the
 * in-memory registry (voie B) with ingredient contexts. Proves:
 * - the chef's three validated tests: identity without reference
 *   (`{ verdict: 'exact', value: x }`, F2-L1 format, unchanged), the availability
 *   guard intact beside a successful identity conversion, and the
 *   anti-bypass check (a conversion never changes the mode decision);
 * - the resolution priority identity → standard (registry) → standard (F2-L1 text
 *   mechanics) → specific (equivalences through the reference) → impossible;
 * - estimated propagation: a composed conversion is `estimated` as soon as one leg
 *   is estimated, never presented as exact — `approximate` stays reserved;
 * - the two cache namespaces: standard by pair (shared), specific by
 *   (ingredient, pair) — never shared between ingredients.
 */

import { describe, expect, it } from 'vitest';
import { convertRequired } from './verdicts';
import { createMemoryRegistry, type RegistryUnitAlias, type UnitRecord } from './registry';
import {
  createIngredientConversionService,
  convertWithIngredient,
  type IngredientConversionResult,
} from './conversionService';
import {
  parseIngredientConversionContext,
  quantitativeAnalysisAllowed,
  type IngredientConversionContext,
} from './conversionContext';

const units: UnitRecord[] = [
  { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
  { id: 'kg', dimension: 'mass', factorToBase: 1000, active: true },
  { id: 'ml', dimension: 'volume', factorToBase: 1, active: true },
  { id: 'l', dimension: 'volume', factorToBase: 1000, active: true },
  { id: '400-ml-box', dimension: 'volume', factorToBase: 400, active: true },
  { id: 'cas', dimension: 'volume', active: true },
  { id: 'cac', dimension: 'volume', active: true },
  { id: 'piece', active: true },
  { id: 'botte', active: true },
];
const aliases: RegistryUnitAlias[] = [
  { alias: 'KG', unitId: 'kg' },
  { alias: 'boîte (400 ml)', unitId: '400-ml-box' },
  { alias: 'c.à.s', unitId: 'cas' },
  { alias: 'c.à.c', unitId: 'cac' },
  { alias: 'pièce', unitId: 'piece' },
  { alias: 'pièces', unitId: 'piece' },
  { alias: 'botte', unitId: 'botte' },
];
const lookup = createMemoryRegistry(units, aliases);

/** Tomato: reference g, a bottle-equivalent estimated spoon, an exact piece. */
const tomato = parseIngredientConversionContext({
  ingredientId: 'ing_tomate',
  referenceUnitId: 'g',
  equivalences: [
    { unitId: 'cas', referenceUnitsPerUnit: 15, accuracy: 'estimated', note: 'cuillère de coulis' },
    { unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'exact', note: 'tomate moyenne' },
    { unitId: 'botte', referenceUnitsPerUnit: 500, accuracy: 'estimated' },
  ],
})!;
/** Presence-only ingredient: no reference, no equivalence. */
const salt = parseIngredientConversionContext({ ingredientId: 'ing_sel', equivalences: [] })!;

const convert = (quantity: number, unit: string, target: string, context: IngredientConversionContext) =>
  convertWithIngredient(quantity, unit, target, context, lookup);

describe('identity conversion — reference or not (chef tests, F2-L1 format unchanged)', () => {
  it('converts a unit to itself exactly, without any ingredient reference', () => {
    expect(convert(3, 'pièce', 'pièce', salt)).toEqual({ verdict: 'exact', value: 3 });
    expect(convert(3, 'pièces', 'pièce', salt)).toEqual({ verdict: 'exact', value: 3 });
  });

  it('converts an unregistered label to itself (raw identity, presence-only ingredient)', () => {
    expect(convert(2, 'c.à.s / L', 'c.à.s / L', salt)).toEqual({ verdict: 'exact', value: 2 });
  });

  it('keeps the identity exact for a dimensioned unit without reference', () => {
    expect(convert(1.5, 'kg', 'kg', salt)).toEqual({ verdict: 'exact', value: 1.5 });
  });
});

describe('availability guard — conversion never authorizes a quantitative analysis', () => {
  it('keeps presence-only beside a successful identity conversion (same context)', () => {
    const context = parseIngredientConversionContext({ ingredientId: 'ing_sel', equivalences: [] })!;
    expect(quantitativeAnalysisAllowed(context)).toBe(false);
    expect(convert(3, 'pièce', 'pièce', context)).toEqual({ verdict: 'exact', value: 3 });
  });

  it('stays presence-only even when the need is written in the same unit as the stock', () => {
    const context = parseIngredientConversionContext({ ingredientId: 'ing_farine', equivalences: [] })!;
    // The only conversion an analysis would need here is the identity — it succeeds —
    // and the mode decision still forbids any quantitative conclusion.
    expect(convert(500, 'g', 'g', context).verdict).toBe('exact');
    expect(quantitativeAnalysisAllowed(context)).toBe(false);
  });

  it('never produces a quantitative verdict from a conversion result (no quantitative field)', () => {
    const result: IngredientConversionResult = convert(3, 'pièce', 'pièce', salt);
    expect(Object.keys(result)).not.toContain('conclusion');
    expect(Object.keys(result)).not.toContain('missing');
  });
});

describe('standard conversions — registry factors, then the F2-L1 text mechanics', () => {
  it('converts through registry factors in BOTH directions (g → kg, ml → L: the inverse exact)', () => {
    expect(convert(500, 'g', 'kg', tomato)).toEqual({ verdict: 'exact', value: 0.5 });
    expect(convert(1.5, 'kg', 'g', tomato)).toEqual({ verdict: 'exact', value: 1500 });
    expect(convert(300, 'ml', 'l', tomato)).toEqual({ verdict: 'exact', value: 0.3 });
    expect(convert(2, 'l', 'ml', tomato)).toEqual({ verdict: 'exact', value: 2000 });
  });

  it('converts through registry factors (2 kg → g, L → ml, composed purchase unit)', () => {
    expect(convert(2, 'kg', 'g', salt)).toEqual({ verdict: 'exact', value: 2000 });
    expect(convert(1, 'l', 'ml', salt)).toEqual({ verdict: 'exact', value: 1000 });
    expect(convert(2, 'boîte (400 ml)', 'l', salt)).toEqual({ verdict: 'exact', value: 0.8 });
  });

  it('falls back to the qualified F2-L1 text mechanics for unregistered aliases', () => {
    expect(convert(1500, 'gr', 'kg', salt)).toEqual({ verdict: 'exact', value: 1.5 });
  });

  it('keeps counted things self-consistent and never invents between different counted things', () => {
    expect(convert(4, 'botte', 'botte', salt)).toEqual({ verdict: 'exact', value: 4 });
    // Both units known, no equivalence configured: the missing configuration is explicit
    // — never an invented value (with equivalences, botte→pièce composes through the
    // reference, see "composes two specific units").
    expect(convert(4, 'botte', 'pièce', salt)).toEqual({ verdict: 'impossible', reason: 'no-equivalence' });
  });

  it('converts zero and negative quantities mechanically; rejects non-finite ones', () => {
    expect(convert(0, 'kg', 'g', salt)).toEqual({ verdict: 'exact', value: 0 });
    expect(convert(-2, 'kg', 'g', salt)).toEqual({ verdict: 'exact', value: -2000 });
    expect(convert(Number.POSITIVE_INFINITY, 'kg', 'g', salt)).toEqual({
      verdict: 'impossible',
      reason: 'invalid-quantity',
    });
    expect(convert(Number.NaN, 'kg', 'g', salt)).toEqual({ verdict: 'impossible', reason: 'invalid-quantity' });
  });
});

describe('specific conversions — equivalences through the ingredient reference', () => {
  it('converts through an exact equivalence (piece → g)', () => {
    expect(convert(2, 'pièce', 'g', tomato)).toEqual({ verdict: 'exact', value: 240 });
  });

  it('marks an estimated equivalence as estimated, never exact (spoon → g)', () => {
    expect(convert(2, 'c.à.s', 'g', tomato)).toEqual({ verdict: 'estimated', value: 30 });
  });

  it('composes two specific units through the reference, propagating the estimation', () => {
    expect(convert(1, 'botte', 'pièce', tomato)).toEqual({ verdict: 'estimated', value: 4.167 });
    expect(convert(1, 'pièce', 'botte', tomato)).toEqual({ verdict: 'estimated', value: 0.24 });
  });

  it('composes a specific unit with a dimensioned one (spoon → kg, estimated × exact leg)', () => {
    expect(convert(2, 'c.à.s', 'kg', tomato)).toEqual({ verdict: 'estimated', value: 0.03 });
  });

  it('stays exact when both legs are exact (piece → botte would need an exact botte)', () => {
    const exact = parseIngredientConversionContext({
      ingredientId: 'ing_carotte',
      referenceUnitId: 'g',
      equivalences: [
        { unitId: 'piece', referenceUnitsPerUnit: 80, accuracy: 'exact' },
        { unitId: 'botte', referenceUnitsPerUnit: 400, accuracy: 'exact' },
      ],
    })!;
    expect(convert(1, 'botte', 'piece', exact)).toEqual({ verdict: 'exact', value: 5 });
  });

  it('converts towards the reference itself and back', () => {
    expect(convert(1, 'c.à.s', 'g', tomato)).toEqual({ verdict: 'estimated', value: 15 });
    expect(convert(30, 'g', 'c.à.s', tomato)).toEqual({ verdict: 'estimated', value: 2 });
  });

  it('never invents a conversion: no equivalence, explicit no-equivalence', () => {
    expect(convert(1, 'pièce', 'g', salt)).toEqual({ verdict: 'impossible', reason: 'no-equivalence' });
    expect(convert(1, 'pièce', 'botte', salt)).toEqual({ verdict: 'impossible', reason: 'no-equivalence' });
  });

  it('rounds composed values to the existing 3-decimal rule', () => {
    expect(convert(1, 'botte', 'pièce', tomato)).toMatchObject({ verdict: 'estimated', value: 4.167 });
  });
});

describe('D5 written forms — qualifiers stripped as fallback, per-ingredient aliases', () => {
  // D5 N1/N2 (28/11): a trailing parenthesised qualifier is a descriptor, never a unit —
  // resolved as a FALLBACK so composed labels (« boîte (400 ml) ») keep resolving verbatim.
  it('resolves a recipe form through its stripped qualifier (g (blanc ou cuisse) → g)', () => {
    expect(convert(300, 'g (blanc ou cuisse)', 'kg', tomato)).toEqual({ verdict: 'exact', value: 0.3 });
  });

  it('keeps composed labels verbatim-first (boîte (400 ml) → l stays exact standard)', () => {
    expect(convert(2, 'boîte (400 ml)', 'l', salt)).toEqual({ verdict: 'exact', value: 0.8 });
  });

  // D5 N3: the per-ingredient written form (« baguette » for the bread ingredient only)
  // resolves through context.unitAliases — never a global alias, never a new unit.
  const bread: IngredientConversionContext = {
    ingredientId: 'ing_pain_baguette',
    referenceUnitId: 'g',
    equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 300, accuracy: 'estimated' }],
    allowedUnitIds: ['piece'],
    unitAliases: { baguette: 'piece' },
  };
  it('resolves the ingredient written form through its alias (baguette → pièce → g, estimated)', () => {
    expect(convert(1, 'baguette (s rassis)', 'g', bread)).toEqual({ verdict: 'estimated', value: 300 });
  });

  it('never leaks a per-ingredient alias to another ingredient (no global alias)', () => {
    expect(convert(1, 'baguette', 'g', tomato).verdict).toBe('impossible');
  });

  it('a parenthesised whole form is never stripped away', () => {
    expect(convert(1, '(pièce)', 'g', tomato).verdict).toBe('impossible');
  });
});

describe('cache namespaces — standard by pair, specific by (ingredient, pair)', () => {
  it('never shares a specific plan between two ingredients', () => {
    const a = parseIngredientConversionContext({
      ingredientId: 'ing_a',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'exact' }],
    })!;
    const b = parseIngredientConversionContext({
      ingredientId: 'ing_b',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 90, accuracy: 'exact' }],
    })!;
    const service = createIngredientConversionService(lookup);
    expect(service.convertWithIngredient(1, 'pièce', 'g', a)).toEqual({ verdict: 'exact', value: 120 });
    expect(service.convertWithIngredient(1, 'pièce', 'g', b)).toEqual({ verdict: 'exact', value: 90 });
  });

  it('keeps the standard namespace shared and the ingredient namespace separated', () => {
    const service = createIngredientConversionService(lookup);
    service.convertWithIngredient(2, 'kg', 'g', salt);
    service.convertWithIngredient(2, 'kg', 'g', tomato);
    service.convertWithIngredient(1, 'pièce', 'g', tomato);
    const sizes = service.sizes();
    expect(sizes.standard).toBe(2); // kg>g and pièce>g pairs resolved once
    expect(sizes.ingredient).toBe(1); // pièce>g specific plan, tomato only
  });
});

describe('exhaustive sweep — `approximate` stays reserved (lot F2-L1 invariant)', () => {
  it('produces no `approximate` verdict across every case of this suite', () => {
    const results: IngredientConversionResult[] = [];
    for (const a of ['g', 'kg', 'ml', 'l', 'pièce', 'botte', 'c.à.s', 'c.à.s / L']) {
      for (const b of ['g', 'kg', 'ml', 'l', 'pièce', 'botte', 'c.à.s', 'c.à.s / L']) {
        results.push(convert(1, a, b, tomato));
        results.push(convert(1, a, b, salt));
      }
    }
    // The reserved `approximate` stays unproduced by the F2-L1 verdicts themselves
    // (same sweep as `verdicts.test.ts`, restated through the composed pairs).
    for (const a of ['g', 'kg', 'ml', 'l', 'pièce', 'botte', 'c.à.s', 'c.à.s / L']) {
      for (const b of ['g', 'kg', 'ml', 'l', 'pièce', 'botte', 'c.à.s', 'c.à.s / L']) {
        expect(convertRequired(1, a, b).verdict).not.toBe('approximate');
      }
    }
    expect(results.every((r) => r.verdict === 'exact' || r.verdict === 'estimated' || r.verdict === 'impossible')).toBe(
      true
    );
  });
});
