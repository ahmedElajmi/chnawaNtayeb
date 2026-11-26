import { describe, expect, it } from 'vitest';
import { createMemoryRegistry, type IngredientConversionContext, type RegistryUnitLookup } from '../units';
import { assessAvailability, assessAvailabilityItem, type AvailabilityNeed } from './availability';

/** The test registry: mass (g base) and a counted unit, with the standard factors. */
const lookup: RegistryUnitLookup = createMemoryRegistry(
  [
    { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
    { id: 'kg', dimension: 'mass', factorToBase: 1000, active: true },
    { id: 'piece', dimension: undefined, active: true },
  ],
  [
    { alias: 'kg', unitId: 'kg' },
    { alias: 'pièce', unitId: 'piece' },
  ]
);

const context: IngredientConversionContext = {
  ingredientId: 'ing_x',
  referenceUnitId: 'g',
  equivalences: [],
};

const need = (over: Partial<AvailabilityNeed> = {}): AvailabilityNeed => ({
  ingredient_id: 'ing_x',
  quantity: 500,
  unit: 'g',
  ...over,
});

describe('assessAvailabilityItem — quantitative mode', () => {
  it('absent and exhausted are demonstrated insufficiency, whatever the mode', () => {
    expect(assessAvailabilityItem(need(), [], { context, lookup, exhausted: false })).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'absent',
    });
    expect(assessAvailabilityItem(need(), [], { context: null, lookup, exhausted: true })).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exhausted',
    });
  });

  it('a presence-only need is satisfied by presence itself', () => {
    expect(
      assessAvailabilityItem(need({ quantity: undefined, unit: undefined }), [{ unit: 'g' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'confirmed', reason: 'need-without-quantity' });
  });

  it('exact conversion proves sufficiency and insufficiency (the only missing case with a quantity)', () => {
    expect(
      assessAvailabilityItem(need(), [{ quantity: 0.5, unit: 'kg' }], { context, lookup, exhausted: false })
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', convertedNeed: 500, exactSum: 500, estimatedSum: 0 });
    expect(
      assessAvailabilityItem(need({ quantity: 600 }), [{ quantity: 0.5, unit: 'kg' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exact-insufficient',
      convertedNeed: 600,
      exactSum: 500,
      estimatedSum: 0,
    });
  });

  it('an estimated coverage stays estimated and is part of the verdict (never silent)', () => {
    const estimatedContext: IngredientConversionContext = {
      ingredientId: 'ing_x',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 100, accuracy: 'estimated' }],
    };
    const result = assessAvailabilityItem(need({ quantity: 100 }), [{ quantity: 1, unit: 'piece' }], {
      context: estimatedContext,
      lookup,
      exhausted: false,
    });
    expect(result).toMatchObject({ conclusion: 'estimated', reason: 'estimated-sufficient' });
  });

  it('an estimate below the need NEVER demonstrates insufficiency (non-bornes rule)', () => {
    const estimatedContext: IngredientConversionContext = {
      ingredientId: 'ing_x',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 100, accuracy: 'estimated' }],
    };
    expect(
      assessAvailabilityItem(need({ quantity: 500 }), [{ quantity: 1, unit: 'piece' }], {
        context: estimatedContext,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'estimated-insufficient' });
  });

  it('a presence-only stock entry can never prove a shortfall (unknown amount)', () => {
    expect(
      assessAvailabilityItem(need({ quantity: 600 }), [{ unit: 'g' }, { quantity: 0.2, unit: 'kg' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'stock-without-quantity' });
  });

  it('an impossible conversion is indeterminate, never missing (C2)', () => {
    expect(
      assessAvailabilityItem(need(), [{ quantity: 2, unit: 'piece' }], { context, lookup, exhausted: false })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'conversion-impossible' });
  });

  it('the mode gate: a context without a reference unit forbids quantitative conclusions', () => {
    expect(
      assessAvailabilityItem(need(), [{ quantity: 100, unit: 'g' }], { context: null, lookup, exhausted: false })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'quantitative-not-allowed' });
  });
});

describe('assessAvailability — recipe aggregation (the honest worst item wins)', () => {
  const stock = new Map<string, readonly { quantity?: number; unit?: string }[]>([
    ['ing_a', [{ quantity: 1, unit: 'kg' }]],
    ['ing_b', [{ quantity: 100, unit: 'g' }]],
    ['ing_c', []],
  ]);
  const contexts = new Map<string, IngredientConversionContext>([
    ['ing_a', { ingredientId: 'ing_a', referenceUnitId: 'g', equivalences: [] }],
    ['ing_b', { ingredientId: 'ing_b', referenceUnitId: 'g', equivalences: [] }],
    ['ing_c', { ingredientId: 'ing_c', referenceUnitId: 'g', equivalences: [] }],
  ]);

  it('all confirmed → confirmed', () => {
    const result = assessAvailability(
      [need({ ingredient_id: 'ing_a' }), need({ ingredient_id: 'ing_b', quantity: 100 })],
      stock,
      new Set(),
      contexts,
      lookup
    );
    expect(result).toMatchObject({ conclusion: 'confirmed', confirmed: 2 });
  });

  it('one missing item makes the recipe insufficient-demonstrated', () => {
    const result = assessAvailability(
      [need({ ingredient_id: 'ing_a' }), need({ ingredient_id: 'ing_c' })],
      stock,
      new Set(),
      contexts,
      lookup
    );
    expect(result).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      confirmed: 1,
      insufficient: 1,
    });
  });

  it('an exact shortfall is demonstrated; indeterminate wins over estimated and confirmed', () => {
    const result = assessAvailability(
      [need({ ingredient_id: 'ing_a' }), need({ ingredient_id: 'ing_b', quantity: 600 })],
      stock,
      new Set(),
      contexts,
      lookup
    );
    expect(result).toMatchObject({ conclusion: 'insufficient-demonstrated', confirmed: 1, insufficient: 1 });
    expect(result.items.find((i) => i.ingredient_id === 'ing_b')).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exact-insufficient',
    });
  });

  it('C2: an indeterminate item never says missing, and still leads the aggregation', () => {
    const indeterminateContexts = new Map<string, IngredientConversionContext>([
      ['ing_a', { ingredientId: 'ing_a', referenceUnitId: 'g', equivalences: [] }],
      // ing_b has NO reference unit: the quantitative analysis is not allowed for it.
      ['ing_b', { ingredientId: 'ing_b', equivalences: [] }],
    ]);
    // ing_b: exact proof (100 g < 600 g) would be insufficient — but the mode gate is off:
    // no reference unit in the context → indeterminate, never missing.
    const result = assessAvailability(
      [need({ ingredient_id: 'ing_a' }), need({ ingredient_id: 'ing_b', quantity: 600 })],
      stock,
      new Set(),
      indeterminateContexts,
      lookup
    );
    expect(result).toMatchObject({ conclusion: 'indeterminate', confirmed: 1, indeterminate: 1 });
    expect(result.items.find((i) => i.ingredient_id === 'ing_b')).toMatchObject({
      conclusion: 'indeterminate',
      reason: 'quantitative-not-allowed',
    });
  });
});
