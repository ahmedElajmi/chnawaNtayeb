import { describe, expect, it } from 'vitest';
import { createMemoryRegistry, type IngredientConversionContext, type RegistryUnitLookup } from '../units';
import { assessAvailability, assessAvailabilityItem, sumStockQuantities, type AvailabilityNeed } from './availability';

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
    ).toMatchObject({
      conclusion: 'confirmed',
      reason: 'exact-sufficient',
      convertedNeed: 500,
      exactSum: 500,
      estimatedSum: 0,
    });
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

describe('sumStockQuantities — the honest sum of compatible quantities (lot F2-C)', () => {
  it('adds compatible quantities written in different units of the same family (0.5 kg + 200 g = 700 g)', () => {
    const sum = sumStockQuantities(
      [
        { quantity: 0.5, unit: 'kg' },
        { quantity: 200, unit: 'g' },
        { quantity: 100, unit: 'g' },
      ],
      'g',
      context,
      lookup
    );
    expect(sum).toEqual({ exactSum: 800, estimatedSum: 0, hasUnknown: false, hasImpossible: false });
  });

  it('tracks estimated contributions separately (never mixed into the exact sum)', () => {
    const estimatedContext: IngredientConversionContext = {
      ingredientId: 'ing_x',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 100, accuracy: 'estimated' }],
    };
    const sum = sumStockQuantities(
      [
        { quantity: 200, unit: 'g' },
        { quantity: 2, unit: 'piece' },
      ],
      'g',
      estimatedContext,
      lookup
    );
    expect(sum).toEqual({ exactSum: 200, estimatedSum: 200, hasUnknown: false, hasImpossible: false });
  });

  it('a presence-only entry is an unknown amount (can only help, never be bounded)', () => {
    const sum = sumStockQuantities([{ unit: 'g' }, { quantity: 100, unit: 'g' }], 'g', context, lookup);
    expect(sum).toEqual({ exactSum: 100, estimatedSum: 0, hasUnknown: true, hasImpossible: false });
  });

  it('an impossible conversion never mixes into a sum (two counted things never add up)', () => {
    const sum = sumStockQuantities(
      [
        { quantity: 100, unit: 'g' },
        { quantity: 2, unit: 'piece' },
      ],
      'g',
      context,
      lookup
    );
    expect(sum).toEqual({ exactSum: 100, estimatedSum: 0, hasUnknown: false, hasImpossible: true });
  });
});

describe('inverse conversions — the same verdict in both directions (lot F2-C)', () => {
  it('an exact standard conversion holds both ways through the assessment (need in kg, stock in g — and back)', () => {
    // need 1 kg, stock 1500 g: more than the need, exact
    expect(
      assessAvailabilityItem(need({ quantity: 1, unit: 'kg' }), [{ quantity: 1500, unit: 'g' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', exactSum: 1.5, convertedNeed: 1 });
    // the inverse: need 1500 g, stock 1 kg: less than the need, exact shortfall
    expect(
      assessAvailabilityItem(need({ quantity: 1500, unit: 'g' }), [{ quantity: 1, unit: 'kg' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exact-insufficient',
      exactSum: 1000,
      convertedNeed: 1500,
    });
  });

  it('an estimated equivalence stays estimated in the inverse direction (piece stock against a kg need)', () => {
    const estimatedContext: IngredientConversionContext = {
      ingredientId: 'ing_x',
      referenceUnitId: 'g',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 100, accuracy: 'estimated' }],
    };
    expect(
      assessAvailabilityItem(need({ quantity: 0.5, unit: 'kg' }), [{ quantity: 6, unit: 'piece' }], {
        context: estimatedContext,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'estimated', reason: 'estimated-sufficient', estimatedSum: 0.6 });
  });
});

/* Matrix C (chef GO 28/11): an impossible entry is a KNOWN amount whose conversion into
 * the need's unit is unknown — it can only ADD stock. It never invalidates a proven
 * coverage (exact or marked-estimated), and never allows a demonstrated insufficiency
 * either (non-bornes rule, C2 preserved). Modes and exhaustion are unchanged. */
describe('assessAvailabilityItem — impossible vs exact coverage (matrix C)', () => {
  const estimatedContext: IngredientConversionContext = {
    ingredientId: 'ing_x',
    referenceUnitId: 'g',
    equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 100, accuracy: 'estimated' }],
  };

  it('matrix 1: exact sufficient coverage wins over an impossible entry (confirmed)', () => {
    expect(
      assessAvailabilityItem(
        need(),
        [
          { quantity: 2, unit: 'piece' },
          { quantity: 0.5, unit: 'kg' },
        ],
        {
          context,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', exactSum: 500, estimatedSum: 0 });
  });

  it('matrix 2: several exact contributions whose sum covers the need (confirmed)', () => {
    expect(
      assessAvailabilityItem(
        need(),
        [
          { quantity: 0.3, unit: 'kg' },
          { quantity: 200, unit: 'g' },
        ],
        {
          context,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', exactSum: 500 });
  });

  it('matrix 3: exact below the need + estimated coverage → estimated (sums kept separate)', () => {
    expect(
      assessAvailabilityItem(
        need({ quantity: 1000 }),
        [
          { quantity: 0.5, unit: 'kg' },
          { quantity: 6, unit: 'piece' },
        ],
        {
          context: estimatedContext,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({
      conclusion: 'estimated',
      reason: 'estimated-sufficient',
      exactSum: 500,
      estimatedSum: 600,
    });
  });

  it('matrix 4: exact sufficient + estimated extra stays confirmed', () => {
    expect(
      assessAvailabilityItem(
        need(),
        [
          { quantity: 3, unit: 'piece' },
          { quantity: 0.6, unit: 'kg' },
        ],
        {
          context: estimatedContext,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', exactSum: 600, estimatedSum: 0 });
  });

  it('matrix 5: presence-only entry + exact shortfall is indeterminate (stock-without-quantity)', () => {
    expect(
      assessAvailabilityItem(need({ quantity: 600 }), [{ unit: 'g' }, { quantity: 0.2, unit: 'kg' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'stock-without-quantity' });
  });

  it('matrix 6: impossible entry + exact shortfall stays indeterminate, never missing (C2)', () => {
    expect(
      assessAvailabilityItem(
        need({ quantity: 1000 }),
        [
          { quantity: 2, unit: 'piece' },
          { quantity: 0.2, unit: 'kg' },
        ],
        {
          context,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'conversion-impossible' });
  });

  it('matrix 7: impossible entry + exact shortfall + estimated coverage → estimated', () => {
    expect(
      assessAvailabilityItem(
        need({ quantity: 1000 }),
        [
          { quantity: 2, unit: 'bottle' },
          { quantity: 0.2, unit: 'kg' },
          { quantity: 9, unit: 'piece' },
        ],
        {
          context: estimatedContext,
          lookup,
          exhausted: false,
        }
      )
    ).toMatchObject({ conclusion: 'estimated', reason: 'estimated-sufficient', exactSum: 200, estimatedSum: 900 });
  });

  it('matrix 8: a need in a unit the registry cannot resolve is indeterminate, never missing', () => {
    expect(
      assessAvailabilityItem(need({ quantity: 2, unit: 'spoon' }), [{ quantity: 100, unit: 'g' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'conversion-impossible' });
  });

  it('matrix 13: a presence-only entry beside exact sufficient coverage stays confirmed', () => {
    expect(
      assessAvailabilityItem(need(), [{ unit: 'g' }, { quantity: 0.5, unit: 'kg' }], {
        context,
        lookup,
        exhausted: false,
      })
    ).toMatchObject({ conclusion: 'confirmed', reason: 'exact-sufficient', exactSum: 500 });
  });

  it('matrix 12: exhaustion behaves identically with an impossible entry (no regression)', () => {
    // Case 12: explicit exhaustion is an EMPTY view (the caller passes no entries — the
    // engine's indexStockEntries maps every exhausted ingredient to an empty list).
    expect(assessAvailabilityItem(need(), [], { context, lookup, exhausted: true })).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exhausted',
    });
    // And an exhausted ingredient with leftover entries in the map still never says
    // missing because of them (the view is emptied by the caller, not by the entries).
    expect(
      assessAvailabilityItem(need(), [{ quantity: 2, unit: 'piece' }], { context, lookup, exhausted: true })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'conversion-impossible' });
    // And in the same view (all), the same entries stay indeterminate, never missing.
    expect(
      assessAvailabilityItem(need(), [{ quantity: 2, unit: 'piece' }], { context, lookup, exhausted: false })
    ).toMatchObject({ conclusion: 'indeterminate', reason: 'conversion-impossible' });
  });
});
