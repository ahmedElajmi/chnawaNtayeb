/**
 * Persistence documents of the central unit registry (lot F2-L2-a): the `unit_dimensions`
 * and `ingredient_units` collections, written by the publisher accounts, read publicly
 * (the matching engine resolves the ingredient contexts client-side). The persisted
 * `unit_aliases` collection is REMOVED (chef framework 26/11: no alias mechanism — the
 * written forms resolve at runtime through id, code, symbol and the localized names of
 * the global i18n engine, an index derived at execution, nothing stored).
 *
 * The three classes of units live in the evolved `units` collection (`info.ts`):
 * dimensioned standard units, counted/commercial units — and the ambiguous label
 * « c.à.s / L » is simply no unit anywhere.
 *
 * Document naming follows the model validated by the chef: snake_case persisted fields,
 * the CT-A1/CT-A2 contract types stay separate (mapping functions below). Integrity:
 * C4 (a unit is never deleted — deactivation travels on the unit document), one
 * equivalence per (ingredient, unit) couple (the document id is deterministic,
 * `ingredientUnitId`).
 *
 * Pure TypeScript: external data is re-read by the parsers, nothing trusted raw.
 */

import type { Versioned } from '../sync';
import { UNIT_ID_PATTERN, type UnitDimension } from './info';

/* ------------------------------------------------------------------ */
/* unit_dimensions                                                     */
/* ------------------------------------------------------------------ */

/** One physical dimension of the registry (mass, volume): a tiny seeded taxonomy, never
 *  a "count" dimension (chef correction). Localized labels follow the product convention. */
export interface UnitDimensionDoc extends Versioned {
  id: UnitDimension;
  label_fr: string;
  label_derja: string;
  label_ar: string;
}

/** Re-reads a dimension document; null when invalid. */
export function parseStoredUnitDimension(raw: unknown): UnitDimensionDoc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (shape.deleted === true) return null;
  const id = typeof shape.id === 'string' ? (shape.id as UnitDimension) : null;
  if (!id || !['mass', 'volume'].includes(id)) return null;
  const label_fr = typeof shape.label_fr === 'string' ? shape.label_fr.trim() : '';
  if (!label_fr) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const doc: UnitDimensionDoc = {
    id,
    label_fr,
    label_derja: text(shape.label_derja),
    label_ar: text(shape.label_ar),
  };
  if (typeof shape.revision === 'number') doc.revision = shape.revision;
  return doc;
}

/* ------------------------------------------------------------------ */
/* ingredient_units                                                    */
/* ------------------------------------------------------------------ */

/** One per-ingredient equivalence, relative to the ingredient's reference unit. */
export interface IngredientEquivalenceDoc {
  /** How many reference units one unit of this document is worth. Positive, finite. */
  reference_units_per_unit: number;
  /** `accuracy` characterizes the configured equivalence; a conversion RESULT is
   *  characterized by `verdict` (F2-L1 format) — never mixed. */
  accuracy: 'exact' | 'estimated';
  /** Optional chef-supplied explanation, carried as data (never a display text). */
  note?: string;
}

/**
 * One row of the per-ingredient unit configuration (collection `ingredient_units`,
 * chef-validated model): which units the ingredient may use (`unit_id`), and optionally
 * how they relate to its reference. A unit allowed WITHOUT an equivalence is presence
 * only, never a quantity. One document per (ingredient, unit) couple — deterministic id.
 */
export interface IngredientUnitDoc extends Versioned {
  ingredient_id: string;
  unit_id: string;
  equivalence?: IngredientEquivalenceDoc;
  /** Explicit activation (backoffice, D2/D3 administration): absent or true = active;
   *  false = the row is kept for the admin but INERT for the engine (no equivalence,
   *  unit not allowed). Never inferred — an inert row is an explicit chef choice. */
  active?: boolean;
}

/** Deterministic document id of the (ingredient, unit) couple — unique by construction. */
export function ingredientUnitId(ingredientId: string, unitId: string): string {
  return `iu_${ingredientId}_${unitId}`;
}

const isPositiveFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

const ACCURACIES: readonly string[] = ['exact', 'estimated'];

const parseEquivalence = (raw: unknown): IngredientEquivalenceDoc | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (!isPositiveFinite(shape.reference_units_per_unit)) return null;
  if (!ACCURACIES.includes(shape.accuracy as string)) return null;
  const note = typeof shape.note === 'string' ? shape.note.trim() : '';
  return {
    reference_units_per_unit: shape.reference_units_per_unit,
    accuracy: shape.accuracy as 'exact' | 'estimated',
    ...(note ? { note } : {}),
  };
};

/** Re-reads an ingredient-unit document from outside; null when invalid. */
export function parseStoredIngredientUnit(raw: unknown): IngredientUnitDoc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (shape.deleted === true) return null;
  if (typeof shape.id !== 'string' || !UNIT_ID_PATTERN.test(shape.id)) return null;
  const ingredientId = typeof shape.ingredient_id === 'string' ? shape.ingredient_id.trim() : '';
  const unitId = typeof shape.unit_id === 'string' ? shape.unit_id.trim() : '';
  if (!ingredientId || !UNIT_ID_PATTERN.test(unitId)) return null;
  let equivalence: IngredientEquivalenceDoc | undefined;
  if (shape.equivalence !== undefined) {
    const parsed = parseEquivalence(shape.equivalence);
    if (!parsed) return null;
    equivalence = parsed;
  }
  if (shape.active !== undefined && typeof shape.active !== 'boolean') return null;
  const doc: IngredientUnitDoc = {
    id: shape.id,
    ingredient_id: ingredientId,
    unit_id: unitId,
    ...(equivalence ? { equivalence } : {}),
    ...(shape.active === false ? { active: false } : {}),
  };
  if (typeof shape.revision === 'number') doc.revision = shape.revision;
  return doc;
}

/** Ingredient-unit documents from outside, invalid ones left out. */
export const parseStoredIngredientUnits = (list: readonly unknown[]): IngredientUnitDoc[] =>
  list.flatMap((raw) => {
    const doc = parseStoredIngredientUnit(raw);
    return doc ? [doc] : [];
  });

/** Dimension documents from outside, invalid ones left out. */
export const parseStoredUnitDimensions = (list: readonly unknown[]): UnitDimensionDoc[] =>
  list.flatMap((raw) => {
    const doc = parseStoredUnitDimension(raw);
    return doc ? [doc] : [];
  });

/**
 * Checks one couple before it is saved: non-empty ids, id determinism when the couple is
 * new, and when an equivalence is present it must stay positive finite with a valid
 * accuracy. The unit id EXISTENCE in `units` and the ingredient EXISTENCE in the catalog
 * are checked by the caller (cross-collection context).
 */
export function validateIngredientUnit(candidate: IngredientUnitDoc): { field: string; problem: string }[] {
  const errors: { field: string; problem: string }[] = [];
  if (!candidate.ingredient_id.trim()) errors.push({ field: 'ingredient', problem: 'required' });
  if (!UNIT_ID_PATTERN.test(candidate.unit_id)) errors.push({ field: 'unit', problem: 'invalid' });
  if (candidate.active !== undefined && typeof candidate.active !== 'boolean') {
    errors.push({ field: 'active', problem: 'invalid' });
  }
  if (candidate.equivalence) {
    if (!isPositiveFinite(candidate.equivalence.reference_units_per_unit)) {
      errors.push({ field: 'equivalence', problem: 'reference-units-per-unit' });
    }
    if (!ACCURACIES.includes(candidate.equivalence.accuracy)) {
      errors.push({ field: 'equivalence', problem: 'accuracy' });
    }
  }
  return errors;
}
