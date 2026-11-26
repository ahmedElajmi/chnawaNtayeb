import { describe, expect, it } from 'vitest';
import { createMemoryRegistry, type RegistryUnitLookup } from '../units';
import { applyReferenceChange, previewReferenceChange, type ConfiguredEquivalence } from './referenceChange';
import type { Ingredient } from './types';

const lookup: RegistryUnitLookup = createMemoryRegistry(
  [
    { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
    { id: 'ml', dimension: 'volume', factorToBase: 1, active: true },
  ],
  []
);

const ingredient = (reference: string | undefined): Ingredient =>
  ({
    id: 'ing_x',
    name_fr: 'X',
    name_derja: '',
    name_ar: '',
    category: 'other',
    default_purchase_unit_id: 'g',
    price_min_tnd: 1,
    price_max_tnd: 2,
    ...(reference ? { conversion_reference_unit_id: reference } : {}),
  }) as Ingredient;

const equivalence = (unitId: string, referenceUnitsPerUnit = 5): ConfiguredEquivalence => ({
  unitId,
  referenceUnitsPerUnit,
  accuracy: 'exact',
});

describe('previewReferenceChange', () => {
  it('refuses an unknown next reference (exact FK, never approximate)', () => {
    expect(previewReferenceChange(ingredient('g'), 'spoon-unknown', [], lookup)).toBeNull();
    expect(previewReferenceChange(ingredient('g'), '', [], lookup)).toBeNull();
  });

  it('resolves the next reference by id or exact label', () => {
    expect(previewReferenceChange(ingredient('g'), 'ml', [], lookup)).toMatchObject({
      nextReference: 'ml',
      changed: true,
      invalidated: [],
    });
  });

  it('states which equivalences become unusable (their factor changes meaning)', () => {
    const equivalences = [equivalence('ml', 1.1), equivalence('piece', 80)];
    const preview = previewReferenceChange(ingredient('g'), 'ml', equivalences, lookup);
    expect(preview).toMatchObject({ changed: true, kept: [] });
    expect(preview?.invalidated).toEqual(equivalences);
  });

  it('a same-reference request changes nothing and keeps every equivalence', () => {
    const equivalences = [equivalence('ml', 1.1)];
    const preview = previewReferenceChange(ingredient('ml'), 'ml', equivalences, lookup);
    expect(preview).toMatchObject({ changed: false, invalidated: [], kept: equivalences });
  });
});

describe('applyReferenceChange — protected', () => {
  it('refuses before anything is written: unknown reference, no change, unconfirmed losses', () => {
    const equivalences = [equivalence('ml')];
    expect(
      applyReferenceChange(ingredient('g'), 'nope', equivalences, { lookup, confirmLosses: true, now: 'T' })
    ).toEqual({
      ok: false,
      reason: 'unknown-reference',
    });
    expect(
      applyReferenceChange(ingredient('ml'), 'ml', equivalences, { lookup, confirmLosses: true, now: 'T' })
    ).toEqual({
      ok: false,
      reason: 'no-change',
    });
    expect(
      applyReferenceChange(ingredient('g'), 'ml', equivalences, { lookup, confirmLosses: false, now: 'T' })
    ).toEqual({
      ok: false,
      reason: 'unconfirmed-losses',
    });
  });

  it('applies with explicit confirmation: equivalences dropped (never recomputed), audit produced', () => {
    const equivalences = [equivalence('ml', 1.1), equivalence('piece', 80)];
    const result = applyReferenceChange(ingredient('g'), 'ml', equivalences, {
      lookup,
      confirmLosses: true,
      now: '2026-11-26T10:00:00Z',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ingredient.conversion_reference_unit_id).toBe('ml');
    expect(result.equivalences).toEqual([]); // dropped, never recomputed, never invented
    expect(result.audit).toEqual({
      ingredient_id: 'ing_x',
      previous_reference: 'g',
      next_reference: 'ml',
      invalidated_unit_ids: ['ml', 'piece'],
      changed_at: '2026-11-26T10:00:00Z',
    });
  });

  it('applies without confirmation when no equivalence exists (nothing is lost)', () => {
    const result = applyReferenceChange(ingredient('g'), 'ml', [], { lookup, confirmLosses: false, now: 'T' });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.ingredient.conversion_reference_unit_id).toBe('ml');
      expect(result.audit.invalidated_unit_ids).toEqual([]);
    }
  });
});
