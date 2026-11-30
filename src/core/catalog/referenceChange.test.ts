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

  it('applies with explicit confirmation: unconvertible equivalences dropped (never recomputed), audit produced', () => {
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
      invalidated_unit_ids: ['ml', 'piece'], // no exact standard path g → ml: explicit loss
      converted_unit_ids: [],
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

describe('applyReferenceChange — automatic conversion of equivalences (chef rule 6)', () => {
  const massLookup: RegistryUnitLookup = createMemoryRegistry(
    [
      { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
      { id: 'kg', dimension: 'mass', factorToBase: 1000, active: true },
    ],
    []
  );

  it('converts an equivalence when an exact standard path links the references (meaning preserved)', () => {
    // The equivalences were relative to g; the new reference is kg: a unit worth 50 g is
    // worth 0.05 kg — the factor is recalculated, nothing is invented, no confirmation needed.
    const result = applyReferenceChange(ingredient('g'), 'kg', [equivalence('piece', 50)], {
      lookup: massLookup,
      confirmLosses: false,
      now: '2026-11-26T10:00:00Z',
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.ingredient.conversion_reference_unit_id).toBe('kg');
    expect(result.equivalences).toEqual([{ unitId: 'piece', referenceUnitsPerUnit: 0.05, accuracy: 'exact' }]);
    expect(result.audit).toEqual({
      ingredient_id: 'ing_x',
      previous_reference: 'g',
      next_reference: 'kg',
      invalidated_unit_ids: [],
      converted_unit_ids: ['piece'],
      changed_at: '2026-11-26T10:00:00Z',
    });
  });

  it('re-attaches the equivalences unchanged when no previous reference existed (nothing was relative)', () => {
    const result = applyReferenceChange(ingredient(undefined), 'g', [equivalence('kg', 1000)], {
      lookup: massLookup,
      confirmLosses: false,
      now: 'T',
    });
    expect(result).toMatchObject({ ok: true, equivalences: [equivalence('kg', 1000)] });
    if (result.ok) expect(result.audit.converted_unit_ids).toEqual(['kg']);
  });

  it('never converts through an approximate or ambiguous path (no invention)', () => {
    // g -> ml has no exact standard path in the lookup: the equivalence stays invalidated
    // even when a confirmation was given — the conversion itself must not be invented.
    const result = applyReferenceChange(ingredient('g'), 'ml', [equivalence('piece', 50)], {
      lookup,
      confirmLosses: true,
      now: 'T',
    });
    expect(result).toMatchObject({ ok: true, equivalences: [] });
    if (result.ok) expect(result.audit.converted_unit_ids).toEqual([]);
  });
});
