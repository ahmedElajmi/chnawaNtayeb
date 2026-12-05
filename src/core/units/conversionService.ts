/**
 * CT-A3 — ingredient-aware conversion service (F2 operational plan § 3, validated by
 * the chef, frozen before the parallel lanes start). Composes the central registry
 * (CT-A2) with the per-ingredient context (CT-A1) on top of the qualified F2-L1
 * mechanics — `relateUnits`/`convertQuantities`/`convertRequired` stay the single
 * text conversion source (no duplicated rule).
 *
 * Resolution priority (validated arbitrage):
 * 1. **identity** — every known unit converts to itself with `{ verdict: 'exact',
 *    value: x }`, with or without an ingredient reference (F2-L1 result format,
 *    unchanged);
 * 2. **standard** — registry factors (per side: base factors, exact by construction);
 * 3. **standard, text fallback** — the qualified F2-L1 verdicts (mass/volume alias
 *    tables, bracket quantities, counted identity, unknown-but-identical raw texts);
 * 4. **specific** — per-ingredient equivalences through the ingredient's reference;
 *    each side resolves to the reference with the best available path (identity →
 *    standard leg → equivalence), so a spoon-to-kilogram conversion composes an
 *    estimated equivalence with an exact standard leg;
 * 5. **impossible** — explicit reason, nothing invented.
 *
 * Estimated propagation (validated arbitrage): a composed conversion is `estimated`
 * as soon as one leg is estimated — never presented as exact. `accuracy` stays a
 * property of configured equivalences; a conversion *result* is characterized by
 * `verdict` (F2-L1 format).
 *
 * Guard (chef clarification validated before GO): this service only converts units.
 * It never concludes on availability — the mode decision belongs to the analysis
 * layer (lot F2-L2-d) and is `quantitativeAnalysisAllowed` (CT-A1): without a
 * reference, the analysis is presence-only and any quantitative conclusion stays
 * indeterminate, even when an identity conversion succeeds.
 *
 * Pure TypeScript. Rounding follows the existing 3-decimal rule of `convertQuantities`
 * (`units.ts`), unchanged. Quantities: non-finite values are `impossible`
 * (`invalid-quantity`); zero and negative are converted mechanically (their validity
 * belongs to the validators). Caching: the memoized service instance keeps two
 * namespaces — standard results by unit pair (independent of the ingredient),
 * specific plans by (ingredient, pair), never shared between ingredients — per
 * execution, never global mutable state.
 */

import { unitLookupKey } from './info';
import { createConversionTable } from './conversionTable';
import type { RegistryUnitLookup } from './registry';
import {
  equivalenceFor,
  stripUnitQualifier,
  type EquivalenceAccuracy,
  type IngredientConversionContext,
  type IngredientEquivalence,
} from './conversionContext';
import type { ImpossibleReason } from './verdicts';

/** `no-equivalence`: both units are known but the ingredient defines no usable path. */
export type IngredientImpossibleReason = ImpossibleReason | 'no-equivalence';

/** Result format of the ingredient-aware service: the F2-L1 `exact` shape, plus the
 *  composed `estimated` (never an exact) and the explicit impossibilities. */
export type IngredientConversionResult =
  | { verdict: 'exact'; value: number }
  | { verdict: 'estimated'; value: number }
  | { verdict: 'impossible'; reason: IngredientImpossibleReason };

const roundTo3 = (value: number): number => {
  // Same 3-decimal rule as `convertQuantities` (units.ts), unchanged.
  const f = 10 ** 3;
  return Math.round(value * f) / f;
};

/** One side of a specific conversion: how many reference units one unit is worth. */
interface SideResolution {
  referenceUnits: number;
  accuracy: EquivalenceAccuracy;
}

const IDENTITY_SIDE: SideResolution = { referenceUnits: 1, accuracy: 'exact' };

const asSide = (equivalence: IngredientEquivalence): SideResolution => ({
  referenceUnits: equivalence.referenceUnitsPerUnit,
  accuracy: equivalence.accuracy,
});

/**
 * Resolves one unit towards the ingredient's reference: identity, then the standard
 * leg (same dimension, established factors), then the configured equivalence.
 * Returns null when no path exists — nothing is invented.
 */
function resolveSide(
  unitId: string,
  context: IngredientConversionContext,
  lookup: RegistryUnitLookup
): SideResolution | null {
  if (unitId === context.referenceUnitId) return IDENTITY_SIDE;
  const unit = lookup.byId(unitId);
  const reference = context.referenceUnitId ? lookup.byId(context.referenceUnitId) : null;
  if (
    unit?.dimension &&
    reference?.dimension &&
    unit.dimension === reference.dimension &&
    unit.factorToBase !== undefined &&
    reference.factorToBase !== undefined
  ) {
    return { referenceUnits: unit.factorToBase / reference.factorToBase, accuracy: 'exact' };
  }
  const equivalence = equivalenceFor(context, unitId);
  return equivalence ? asSide(equivalence) : null;
}

/**
 * Converts a quantity from one unit to another for one ingredient. Pure convenience
 * wrapper — single source: it delegates to a fresh memoized service (per-use caches,
 * same rule as the F2-L1 conversion table). Engine loops should keep one service
 * instance (`createIngredientConversionService`) instead of calling this per item.
 */
export function convertWithIngredient(
  quantity: number,
  unit: string,
  targetUnit: string,
  context: IngredientConversionContext,
  lookup: RegistryUnitLookup
): IngredientConversionResult {
  return createIngredientConversionService(lookup).convertWithIngredient(quantity, unit, targetUnit, context);
}

/** A resolved conversion plan: how a pair converts, independent of the quantity. */
type ConversionPlan =
  | { kind: 'identity' }
  | { kind: 'standard'; factor: number }
  | { kind: 'text'; unit: string; targetUnit: string }
  | { kind: 'specific'; from: SideResolution; to: SideResolution }
  | { kind: 'impossible'; reason: IngredientImpossibleReason };

/**
 * Memoized ingredient-aware conversion, per execution instance (same rule as the
 * F2-L1 conversion table: created per use, never global). Two namespaces:
 * - `standard`: unit-pair resolutions independent of the ingredient;
 * - `ingredient`: (ingredient, pair) plans, never shared between ingredients.
 * The quantity — and its `invalid-quantity` guard — stays outside the caches.
 */
export interface IngredientConversionService {
  convertWithIngredient(
    quantity: number,
    unit: string,
    targetUnit: string,
    context: IngredientConversionContext
  ): IngredientConversionResult;
  /** Cache sizes of both namespaces (observability and tests). */
  sizes(): { standard: number; ingredient: number };
}

export function createIngredientConversionService(lookup: RegistryUnitLookup): IngredientConversionService {
  // Per-instance text table (same rule as the F2-L1 conversion table: created per use,
  // never global mutable state).
  const textTable = createConversionTable();
  const standardPlans = new Map<string, ConversionPlan>();
  const ingredientPlans = new Map<string, ConversionPlan>();
  const pairKey = (unit: string, targetUnit: string) =>
    JSON.stringify([unitLookupKey(unit), unitLookupKey(targetUnit)]);
  /** D5 N1/N2 + N3: resolution order — (1) the form verbatim (composed labels like
   *  « boîte (400 ml) » ARE registry identities: the qualifier strip must never destroy
   *  them), (2) the form minus its trailing parenthesised qualifier (a descriptive
   *  complement: "g (blanc ou cuisse)" → "g"), (3) the ingredient's own written forms
   *  (per-ingredient rattachement, never global). Null when nothing resolves. */
  const resolveUnitRecord = (form: string, context: IngredientConversionContext) => {
    const direct = lookup.byToken(form);
    if (direct) return direct;
    const stripped = stripUnitQualifier(form);
    if (stripped !== form) {
      const strippedRecord = lookup.byToken(stripped);
      if (strippedRecord) return strippedRecord;
    }
    const aliasTarget = context.unitAliases?.[unitLookupKey(stripped)];
    return aliasTarget ? lookup.byId(aliasTarget) : null;
  };
  const resolvePlan = (
    rawUnit: string,
    rawTargetUnit: string,
    context: IngredientConversionContext
  ): ConversionPlan => {
    // Identity (registry-known units, written forms included — see resolveUnitRecord).
    const from = resolveUnitRecord(rawUnit, context);
    const to = resolveUnitRecord(rawTargetUnit, context);
    if (from && to && from.id === to.id) return { kind: 'identity' };
    // Standard — registry factors.
    if (from && to) {
      const factor = lookup.standardFactor(from.id, to.id);
      if (factor) return { kind: 'standard', factor: factor.factor };
    }
    // Standard — text fallback. The text table resolves the pair once; its per-call
    // verdict depends on the quantity only through `invalid-quantity` (excluded above).
    const textProbe = textTable.convertRequired(1, rawUnit, rawTargetUnit);
    if (textProbe.verdict === 'exact') return { kind: 'text', unit: rawUnit, targetUnit: rawTargetUnit };
    // Specific — equivalences through the reference.
    if (from && to && context.referenceUnitId) {
      const fromSide = resolveSide(from.id, context, lookup);
      const toSide = resolveSide(to.id, context, lookup);
      if (fromSide && toSide) return { kind: 'specific', from: fromSide, to: toSide };
    }
    // Impossible — both units known but no usable path: explicit `no-equivalence`
    // (missing configuration, never invented); a text reason for unknown units.
    if (from && to) return { kind: 'impossible', reason: 'no-equivalence' };
    return { kind: 'impossible', reason: textProbe.verdict === 'impossible' ? textProbe.reason : 'no-equivalence' };
  };
  const apply = (plan: ConversionPlan, quantity: number): IngredientConversionResult => {
    switch (plan.kind) {
      case 'identity':
        return { verdict: 'exact', value: quantity };
      case 'standard':
        return { verdict: 'exact', value: roundTo3(quantity * plan.factor) };
      case 'text': {
        const result = textTable.convertRequired(quantity, plan.unit, plan.targetUnit);
        if (result.verdict === 'exact') return { verdict: 'exact', value: result.value };
        if (result.verdict === 'impossible') return { verdict: 'impossible', reason: result.reason };
        // `approximate` stays reserved (never produced); a text plan that resolved
        // exact at plan time stays exact here — the remaining case cannot occur.
        return { verdict: 'impossible', reason: 'no-equivalence' };
      }
      case 'specific': {
        const value = (quantity * plan.from.referenceUnits) / plan.to.referenceUnits;
        const rounded = roundTo3(value);
        return plan.from.accuracy === 'estimated' || plan.to.accuracy === 'estimated'
          ? { verdict: 'estimated', value: rounded }
          : { verdict: 'exact', value: rounded };
      }
      case 'impossible':
        return { verdict: 'impossible', reason: plan.reason };
    }
  };
  return {
    convertWithIngredient(quantity, unit, targetUnit, context) {
      if (!Number.isFinite(quantity)) return { verdict: 'impossible', reason: 'invalid-quantity' };
      const key = pairKey(unit, targetUnit);
      // Standard pairs resolve once, independent of the ingredient.
      let standardPlan: ConversionPlan | null = standardPlans.get(key) ?? null;
      if (standardPlan === null) {
        const identityPlan = resolvePlan(unit, targetUnit, { ingredientId: '', equivalences: [] });
        if (
          identityPlan.kind === 'identity' ||
          identityPlan.kind === 'standard' ||
          identityPlan.kind === 'text' ||
          identityPlan.kind === 'impossible'
        ) {
          standardPlan = identityPlan;
          standardPlans.set(key, standardPlan);
        } else {
          standardPlan = null;
        }
      }
      if (standardPlan && standardPlan.kind !== 'impossible') {
        return apply(standardPlan, quantity);
      }
      // Specific — per (ingredient, pair), never shared between ingredients.
      const ingredientKey = `${context.ingredientId}\u0000${key}`;
      let ingredientPlan = ingredientPlans.get(ingredientKey);
      if (ingredientPlan === undefined) {
        ingredientPlan = resolvePlan(unit, targetUnit, context);
        ingredientPlans.set(ingredientKey, ingredientPlan);
      }
      return ingredientPlan.kind === 'impossible'
        ? { verdict: 'impossible', reason: ingredientPlan.reason }
        : apply(ingredientPlan, quantity);
    },
    sizes: () => ({ standard: standardPlans.size, ingredient: ingredientPlans.size }),
  };
}
