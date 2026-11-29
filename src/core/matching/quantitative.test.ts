import { describe, expect, it } from 'vitest';
import { createMemoryRegistry, type RegistryUnitLookup } from '../units';
import type { Ingredient, Recipe } from '../catalog/types';
import {
  assessRecipeAvailability,
  buildConversionContexts,
  ingredientConversionContextOf,
  indexStockEntries,
  stockNeedsOf,
  type EngineStockEntry,
  type EngineUnitDoc,
} from './quantitative';

const lookup: RegistryUnitLookup = createMemoryRegistry(
  [
    { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
    { id: 'kg', dimension: 'mass', factorToBase: 1000, active: true },
  ],
  []
);

const ingredient = (id: string, reference?: string): Ingredient =>
  ({
    id,
    name_fr: id,
    name_derja: '',
    name_ar: '',
    category: 'other',
    default_purchase_unit_id: 'g',
    price_min_tnd: 1,
    price_max_tnd: 2,
    ...(reference ? { conversion_reference_unit_id: reference } : {}),
  }) as Ingredient;

const recipe: Recipe = {
  id: 'r1',
  name_fr: 'Plat',
  name_derja: '',
  name_ar: '',
  category: 'plat',
  ingredients: [
    { ingredient_id: 'ing_a', quantity_base: 500, unit: 'g' },
    { ingredient_id: 'ing_b', quantity_base: 2, unit: 'kg', is_optional: true },
    { ingredient_id: 'ing_c', quantity_base: 100, unit: 'g' },
  ],
} as unknown as Recipe;

describe('ingredientConversionContextOf', () => {
  it('presence only without a reference unit (nothing quantitative is allowed, never invented)', () => {
    expect(ingredientConversionContextOf(ingredient('ing_x'), [])).toBeNull();
  });

  it('builds the context from the reference and the configured equivalences (both field spellings)', () => {
    const docs: EngineUnitDoc[] = [
      {
        ingredient_id: 'ing_a',
        unit_id: 'kg',
        equivalence: { unit_id: 'kg', reference_units_per_unit: 1000, accuracy: 'exact' },
      },
      {
        ingredient_id: 'ing_a',
        unit_id: 'piece',
        equivalence: { unitId: 'piece', referenceUnitsPerUnit: 80, accuracy: 'estimated' },
      },
      {
        ingredient_id: 'other',
        unit_id: 'kg',
        equivalence: { unitId: 'kg', referenceUnitsPerUnit: 1000, accuracy: 'exact' },
      },
    ];
    const context = ingredientConversionContextOf(ingredient('ing_a', 'g'), docs);
    expect(context).toMatchObject({ ingredientId: 'ing_a', referenceUnitId: 'g' });
    expect(context?.equivalences).toHaveLength(2);
    expect(context?.allowedUnitIds).toEqual(['kg', 'piece']);
  });

  it('a STORED row shape (unit at the row level) keeps its equivalence — the T1/T2 rehearsal finding', () => {
    // Real storage rows (parseStoredIngredientUnit) hold the unit at doc.unit_id; the
    // equivalence object itself has none. The builder must inherit the row unit — a row
    // whose equivalence is dropped would silently turn every conversion impossible.
    const docs: EngineUnitDoc[] = [
      {
        ingredient_id: 'ing_a',
        unit_id: 'piece',
        equivalence: { reference_units_per_unit: 60, accuracy: 'estimated' } as unknown as EngineUnitDoc['equivalence'],
      },
    ];
    const context = ingredientConversionContextOf(ingredient('ing_a', 'g'), docs);
    expect(context?.equivalences).toEqual([{ unitId: 'piece', referenceUnitsPerUnit: 60, accuracy: 'estimated' }]);
    expect(context?.allowedUnitIds).toEqual(['piece']);
  });

  it('an explicitly deactivated row is inert (kept for the admin, skipped by the engine)', () => {
    const docs: EngineUnitDoc[] = [
      {
        ingredient_id: 'ing_a',
        unit_id: 'piece',
        active: false,
        equivalence: { reference_units_per_unit: 60, accuracy: 'estimated' } as unknown as EngineUnitDoc['equivalence'],
      },
    ];
    const context = ingredientConversionContextOf(ingredient('ing_a', 'g'), docs);
    expect(context?.equivalences).toEqual([]);
    expect(context?.allowedUnitIds).toEqual([]);
  });

  it('an invalid equivalence row is never converted into a factor (no invention)', () => {
    const docs: EngineUnitDoc[] = [
      {
        ingredient_id: 'ing_a',
        unit_id: 'kg',
        equivalence: { unit_id: 'kg', reference_units_per_unit: -5, accuracy: 'exact' },
      },
    ];
    const context = ingredientConversionContextOf(ingredient('ing_a', 'g'), docs);
    expect(context?.equivalences).toEqual([]); // allowed without equivalence: presence only
  });
});

describe('assessRecipeAvailability — the honest verdict rides along the pipeline', () => {
  const ingredients = [ingredient('ing_a', 'g'), ingredient('ing_c', 'g')];
  const contexts = buildConversionContexts(ingredients, []);

  it('exact stock covers the need exactly (kg entries against g needs)', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 0.5, unit: 'kg' },
      { ingredient_id: 'ing_c', quantity: 150, unit: 'g' },
    ];
    const assessment = assessRecipeAvailability(recipe, entries, contexts, lookup);
    expect(assessment.conclusion).toBe('confirmed');
    expect(assessment.confirmed).toBe(2);
  });

  it('an exact shortfall is demonstrated (the only missing case)', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 100, unit: 'g' },
      { ingredient_id: 'ing_c', quantity: 150, unit: 'g' },
    ];
    const assessment = assessRecipeAvailability(recipe, entries, contexts, lookup);
    const a = assessment.items.find((i) => i.ingredient_id === 'ing_a');
    expect(a).toMatchObject({ conclusion: 'insufficient-demonstrated', reason: 'exact-insufficient' });
    expect(assessment.conclusion).toBe('insufficient-demonstrated');
  });

  it('an ingredient without a reference stays indeterminate (presence), never missing (C2)', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 1, unit: 'kg' }, // covered exactly
      { ingredient_id: 'ing_c', quantity: 50, unit: 'g' }, // present, but no context
    ];
    // Only ing_a is configured: ing_c has no context in this catalog view.
    const presentContexts = buildConversionContexts([ingredient('ing_a', 'g')], []);
    const assessment = assessRecipeAvailability(recipe, entries, presentContexts, lookup);
    // ing_c has NO context in this catalog view: presence known, nothing quantitative.
    const c = assessment.items.find((i) => i.ingredient_id === 'ing_c');
    expect(c).toMatchObject({ conclusion: 'indeterminate', reason: 'quantitative-not-allowed' });
    expect(assessment.conclusion).toBe('indeterminate');
  });

  it('optional ingredients are never assessed (the need is the recipe, not the wish list)', () => {
    expect(stockNeedsOf(recipe).map((n) => n.ingredient_id)).toEqual(['ing_a', 'ing_c']);
  });

  it('an exhausted ingredient is explicitly empty (demonstrated), whatever the quantities', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 5, unit: 'kg' },
      { ingredient_id: 'ing_c', quantity: 150, unit: 'g' },
    ];
    const assessment = assessRecipeAvailability(recipe, entries, contexts, lookup, new Set(['ing_c']));
    expect(assessment.items.find((i) => i.ingredient_id === 'ing_c')).toMatchObject({
      conclusion: 'insufficient-demonstrated',
      reason: 'exhausted',
    });
  });

  it('the stock index excludes exhausted entries and keeps an explicit empty bucket', () => {
    const indexed = indexStockEntries(
      [
        { ingredient_id: 'ing_a', quantity: 1, unit: 'kg' },
        { ingredient_id: 'ing_b', quantity: 2, unit: 'kg' },
      ],
      new Set(['ing_a', 'ing_c'])
    );
    expect(indexed.get('ing_a')).toEqual([]); // only exhausted: explicit emptiness
    expect(indexed.get('ing_b')).toHaveLength(1); // untouched
    expect(indexed.get('ing_c')).toEqual([]); // absent + exhausted: same bucket
  });

  it('the mode restricts the index to one stock location (fridge mode drops the pantry entries)', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 0.5, unit: 'kg', location: 'pantry' },
      { ingredient_id: 'ing_c', quantity: 150, unit: 'g', location: 'fridge' },
    ];
    const fridgeIndex = indexStockEntries(entries, new Set(), 'fridge');
    expect(fridgeIndex.has('ing_a')).toBe(false); // pantry-only: not in the fridge view
    expect(fridgeIndex.get('ing_c')).toHaveLength(1);
    const allIndex = indexStockEntries(entries, new Set(), 'all');
    expect(allIndex.get('ing_a')).toHaveLength(1);
    // an unknown location is kept in every mode (never a false absence)
    const unknownIndex = indexStockEntries([{ ingredient_id: 'ing_x', quantity: 1, unit: 'kg' }], new Set(), 'fridge');
    expect(unknownIndex.get('ing_x')).toHaveLength(1);
  });

  it('the recipe assessment respects the mode (pantry stock is not a fridge availability)', () => {
    const entries: EngineStockEntry[] = [
      { ingredient_id: 'ing_a', quantity: 0.5, unit: 'kg', location: 'pantry' },
      { ingredient_id: 'ing_c', quantity: 150, unit: 'g', location: 'pantry' },
    ];
    const fridge = assessRecipeAvailability(recipe, entries, contexts, lookup, new Set(), 'fridge');
    expect(fridge.conclusion).toBe('insufficient-demonstrated');
    expect(fridge.insufficient).toBe(2); // both absent from the requested view
    const all = assessRecipeAvailability(recipe, entries, contexts, lookup, new Set(), 'all');
    expect(all.conclusion).toBe('confirmed');
    expect(all.confirmed).toBe(2);
  });
});
