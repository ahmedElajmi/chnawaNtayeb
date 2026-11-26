/**
 * CT-A1 contract tests — ingredient conversion context (lot F2, execution dossier
 * § 3, frozen before the parallel lanes start). Proves: external data is re-read
 * (nothing trusted raw), equivalences require a reference (coherence), one
 * equivalence per (ingredient, unit) couple, and the single availability mode
 * decision (`quantitativeAnalysisAllowed`) — the guard no conversion can bypass.
 */

import { describe, expect, it } from 'vitest';
import {
  equivalenceFor,
  parseIngredientConversionContext,
  parseIngredientEquivalence,
  quantitativeAnalysisAllowed,
  type IngredientConversionContext,
} from './conversionContext';

const contextWithReference: IngredientConversionContext = {
  ingredientId: 'ing_tomate',
  referenceUnitId: 'g',
  equivalences: [
    { unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'estimated', note: 'tomate moyenne' },
    { unitId: 'botte', referenceUnitsPerUnit: 500, accuracy: 'exact' },
  ],
  allowedUnitIds: ['piece', 'botte', 'g'],
};

describe('parseIngredientConversionContext', () => {
  it('re-reads a complete valid context (reference, equivalences, allowed units)', () => {
    const raw = {
      ingredientId: 'ing_tomate',
      referenceUnitId: 'g',
      equivalences: [
        { unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'estimated', note: 'tomate moyenne' },
        { unitId: 'botte', referenceUnitsPerUnit: 500, accuracy: 'exact' },
      ],
      allowedUnitIds: ['piece', 'botte', 'g'],
    };
    expect(parseIngredientConversionContext(raw)).toEqual(contextWithReference);
  });

  it('accepts a presence-only ingredient without reference and without equivalences', () => {
    const context = parseIngredientConversionContext({ ingredientId: 'ing_sel', allowedUnitIds: ['g', 'pincée'] });
    expect(context).toEqual({ ingredientId: 'ing_sel', equivalences: [], allowedUnitIds: ['g', 'pincée'] });
    expect(context?.referenceUnitId).toBeUndefined();
  });

  it('rejects an equivalence without a reference unit (coherence rule)', () => {
    const raw = {
      ingredientId: 'ing_tomate',
      equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'estimated' }],
    };
    expect(parseIngredientConversionContext(raw)).toBeNull();
  });

  it('rejects non-positive or non-finite equivalence factors', () => {
    for (const referenceUnitsPerUnit of [0, -1, Number.POSITIVE_INFINITY, Number.NaN, '120']) {
      const raw = {
        ingredientId: 'ing_tomate',
        referenceUnitId: 'g',
        equivalences: [{ unitId: 'piece', referenceUnitsPerUnit, accuracy: 'exact' }],
      };
      expect(parseIngredientConversionContext(raw)).toBeNull();
    }
  });

  it('keeps at most one equivalence per (ingredient, unit) couple', () => {
    const raw = {
      ingredientId: 'ing_tomate',
      referenceUnitId: 'g',
      equivalences: [
        { unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'estimated' },
        { unitId: 'piece', referenceUnitsPerUnit: 90, accuracy: 'exact' },
      ],
    };
    const context = parseIngredientConversionContext(raw);
    expect(context?.equivalences).toHaveLength(1);
    expect(context?.equivalences[0]?.referenceUnitsPerUnit).toBe(120);
  });

  it('rejects an unknown accuracy and an empty ingredient id', () => {
    expect(
      parseIngredientConversionContext({
        ingredientId: 'ing_tomate',
        referenceUnitId: 'g',
        equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'guessed' }],
      })
    ).toBeNull();
    expect(parseIngredientConversionContext({ ingredientId: '  ', referenceUnitId: 'g', equivalences: [] })).toBeNull();
  });

  it('trims, de-duplicates and keeps the allowed units (allowed without equivalence stays legal)', () => {
    const context = parseIngredientConversionContext({
      ingredientId: 'ing_tomate',
      referenceUnitId: 'g',
      allowedUnitIds: [' piece ', 'piece', 'botte', ''],
    });
    expect(context?.allowedUnitIds).toEqual(['piece', 'botte']);
  });
});

describe('parseIngredientEquivalence', () => {
  it('keeps a valid equivalence and drops an empty note', () => {
    expect(
      parseIngredientEquivalence({ unitId: 'piece', referenceUnitsPerUnit: 120, accuracy: 'estimated', note: '  ' })
    ).toEqual({
      unitId: 'piece',
      referenceUnitsPerUnit: 120,
      accuracy: 'estimated',
    });
  });
});

describe('quantitativeAnalysisAllowed — the single availability mode decision', () => {
  it('forbids quantitative analysis without a reference (presence only)', () => {
    const context = parseIngredientConversionContext({ ingredientId: 'ing_sel', equivalences: [] })!;
    expect(quantitativeAnalysisAllowed(context)).toBe(false);
  });

  it('allows quantitative analysis only with a reference', () => {
    expect(quantitativeAnalysisAllowed(contextWithReference)).toBe(true);
  });

  it('stays false for an empty reference text', () => {
    const context = parseIngredientConversionContext({
      ingredientId: 'ing_tomate',
      referenceUnitId: '  ',
      equivalences: [],
    })!;
    expect(context.referenceUnitId).toBeUndefined();
    expect(quantitativeAnalysisAllowed(context)).toBe(false);
  });
});

describe('equivalenceFor', () => {
  it('finds the unique equivalence of a unit and returns null otherwise', () => {
    expect(equivalenceFor(contextWithReference, 'piece')?.referenceUnitsPerUnit).toBe(120);
    expect(equivalenceFor(contextWithReference, 'kg')).toBeNull();
  });
});
