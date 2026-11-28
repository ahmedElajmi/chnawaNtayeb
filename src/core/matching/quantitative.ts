/**
 * Quantitative availability for the engine (lot F2-L3, 6b.2 steps 0–2: filters, exact
 * verdict, precision). Bridges the F2 conversion layer (CT-A1/A3, F2-L2-d assessment)
 * into the matching pipeline WITHOUT changing any decision: the tier logic stays
 * presence-based (F3 owns the allocation) — the assessment rides along as honest
 * precision the caller may surface.
 *
 * Nothing is invented: an ingredient without a reference unit (or without configured
 * equivalences) stays presence-only — the assessment then reports `indeterminate`
 * (`quantitative-not-allowed`) instead of pretending.
 */

import type { Ingredient, Recipe } from '../catalog/types';
import type { IngredientConversionContext, IngredientEquivalence, RegistryUnitLookup } from '../units';
import {
  assessAvailability,
  type AvailabilityAssessment,
  type AvailabilityLocationMode,
  type AvailabilityNeed,
} from '../kitchen/availability';
import type { StockLocation } from '../kitchen/entries';

/** One configured equivalence row, as the engine receives it (storage shape accepted). */
export interface EngineEquivalence {
  unit_id?: string;
  unitId?: string;
  reference_units_per_unit?: number;
  referenceUnitsPerUnit?: number;
  accuracy: 'exact' | 'estimated';
  note?: string;
}

/** One ingredient-unit configuration row (collection `ingredient_units`). */
export interface EngineUnitDoc {
  ingredient_id: string;
  unit_id: string;
  equivalence?: EngineEquivalence;
}

/** One stock entry the engine receives (the F1 envelope, reduced to what it reads).
 *  `location` is the F1 entry location: the F1 parser always sets it. */
export interface EngineStockEntry {
  ingredient_id: string;
  quantity?: number;
  unit?: string;
  location?: StockLocation;
}

// T1/T2 rehearsal finding (chef GO 28/11): the STORED row shape carries the unit at the ROW
// level (`doc.unit_id`) — the equivalence object itself never has one. The fallback inherits
// the row's unit so real storage rows are never silently dropped (tests used a shape real
// rows never produce; the gap was latent: no caller supplies unitDocs yet).
const asEquivalence = (raw: EngineEquivalence, rowUnitId?: string): IngredientEquivalence | null => {
  const unitId = raw.unitId ?? raw.unit_id ?? rowUnitId;
  const factor = raw.referenceUnitsPerUnit ?? raw.reference_units_per_unit;
  if (!unitId || typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return null;
  if (raw.accuracy !== 'exact' && raw.accuracy !== 'estimated') return null;
  const note = raw.note?.trim();
  return { unitId, referenceUnitsPerUnit: factor, accuracy: raw.accuracy, ...(note ? { note } : {}) };
};

/** The conversion context of one ingredient, from its configuration: the reference unit
 *  (quantitative gate, CT-A1) and its configured equivalences. Null = presence only
 *  (no reference — nothing quantitative is ever allowed, never invented). */
export function ingredientConversionContextOf(
  ingredient: Ingredient,
  unitDocs: readonly EngineUnitDoc[]
): IngredientConversionContext | null {
  const reference = ingredient.conversion_reference_unit_id;
  if (!reference) return null;
  const equivalences: IngredientEquivalence[] = [];
  const allowed: string[] = [];
  for (const doc of unitDocs) {
    if (doc.ingredient_id !== ingredient.id) continue;
    allowed.push(doc.unit_id);
    const equivalence = doc.equivalence ? asEquivalence(doc.equivalence, doc.unit_id) : null;
    if (equivalence) equivalences.push(equivalence);
  }
  return { ingredientId: ingredient.id, referenceUnitId: reference, equivalences, allowedUnitIds: allowed };
}

/** The contexts of a whole catalog, once per run (the engine loops over recipes). */
export function buildConversionContexts(
  ingredients: readonly Ingredient[],
  unitDocs: readonly EngineUnitDoc[]
): ReadonlyMap<string, IngredientConversionContext> {
  const contexts = new Map<string, IngredientConversionContext>();
  for (const ingredient of ingredients) {
    const context = ingredientConversionContextOf(ingredient, unitDocs);
    if (context) contexts.set(ingredient.id, context);
  }
  return contexts;
}

/** The quantitative needs of one recipe: every non-optional ingredient with its
 *  base-servings quantity and unit (the need is always quantified here — the honest
 *  verdicts handle the stock side's unknowns). */
export function stockNeedsOf(recipe: Recipe): AvailabilityNeed[] {
  return recipe.ingredients
    .filter((item) => !item.is_optional)
    .map((item) => ({ ingredient_id: item.ingredient_id, quantity: item.quantity_base, unit: item.unit }));
}

/** Active stock entries indexed by ingredient id (exhausted ones are excluded by the
 *  caller, or by the explicit exhausted set). `mode` restricts the entries to one stock
 *  location (default `all`): the same pure rule as the availability assessment
 *  (`stockEntriesForAvailabilityMode`), applied BEFORE indexing. */
export function indexStockEntries(
  entries: readonly EngineStockEntry[],
  exhausted: ReadonlySet<string> = new Set(),
  mode: AvailabilityLocationMode = 'all'
): ReadonlyMap<string, readonly EngineStockEntry[]> {
  const indexed = new Map<string, EngineStockEntry[]>();
  for (const entry of entries) {
    if (exhausted.has(entry.ingredient_id)) continue; // never an active entry
    if (mode !== 'all' && entry.location !== undefined && entry.location !== mode) continue;
    // An entry with an unknown location is kept in every mode (same rule as the
    // availability filter: it can only help, never demonstrate an absence).
    const list = indexed.get(entry.ingredient_id) ?? [];
    list.push(entry);
    indexed.set(entry.ingredient_id, list);
  }
  // Every explicitly exhausted ingredient counts as empty, entry or not (the caller
  // knows the exhaustion from the stock, not from the entries here).
  for (const id of exhausted) if (!indexed.has(id)) indexed.set(id, []);
  return indexed;
}

/** The honest quantitative assessment of one recipe against the stock. `mode` restricts
 *  the stock considered available (default `all`: fridge + pantry together). */
export function assessRecipeAvailability(
  recipe: Recipe,
  entries: readonly EngineStockEntry[],
  contexts: ReadonlyMap<string, IngredientConversionContext>,
  lookup: RegistryUnitLookup,
  exhausted: ReadonlySet<string> = new Set(),
  mode: AvailabilityLocationMode = 'all'
): AvailabilityAssessment {
  return assessAvailability(
    stockNeedsOf(recipe),
    indexStockEntries(entries, exhausted, mode),
    exhausted,
    contexts,
    lookup,
    mode
  );
}
