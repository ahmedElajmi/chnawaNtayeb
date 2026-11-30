/**
 * CT-A1 — ingredient conversion context (F2 operational plan § 3, validated by the
 * chef, frozen before the parallel lanes start). The conversion service
 * (`conversionService.ts`, CT-A3) consumes this context; the persisted registry
 * (`registry.ts`, CT-A2 / lot F2-L2-a) supplies the unit identities it refers to.
 *
 * Two layers, never mixed (chef clarification validated before GO):
 * - **unit conversion** (`convertWithIngredient`): an identity conversion
 *   (`{ verdict: 'exact', value: x }`) works with or without a reference — it is a
 *   property of the operation, not an authorization to conclude on availability;
 * - **quantitative availability analysis** (lot F2-L2-d, on top of this context):
 *   forbidden without `referenceUnitId` (`quantitativeAnalysisAllowed`) — presence
 *   only, and any quantitative conclusion stays indeterminate. The mode decision
 *   precedes every conversion, so no conversion — identity included — can bypass
 *   the guard.
 *
 * Pure TypeScript: external data (database, import) is re-read by
 * `parseIngredientConversionContext` — nothing is trusted raw (project rule:
 * validation lives in the core). No equivalence value is ever invented here.
 */

/** `accuracy` characterizes a configured equivalence; a conversion *result* is
 *  characterized by `verdict` (F2-L1 format, unchanged). */
export type EquivalenceAccuracy = 'exact' | 'estimated';

/** One equivalence of one ingredient towards its own reference unit — always per
 *  (ingredient, unit), never shared between ingredients. */
export interface IngredientEquivalence {
  /** Unit of the central registry this equivalence is about (CT-A2). */
  unitId: string;
  /** How many reference units one unit of `unitId` is worth ("botte" = 6 "pièce" → 6). */
  referenceUnitsPerUnit: number;
  accuracy: EquivalenceAccuracy;
  /** Optional chef-supplied explanation, carried as data (never a display text). */
  note?: string;
}

/**
 * The conversion knowledge of one ingredient. `referenceUnitId` is the unit every
 * equivalence is relative to; equivalences without a reference are meaningless
 * (`reference_units_per_unit` would point at nothing), so `parseIngredientConversionContext`
 * rejects that combination — an ingredient without a reference carries no equivalence
 * and allows no quantitative analysis (presence only).
 */
export interface IngredientConversionContext {
  ingredientId: string;
  /** Absent ⇒ quantitative availability analysis is forbidden (presence only). */
  referenceUnitId?: string;
  /** At most one equivalence per (ingredient, unit) couple. */
  equivalences: readonly IngredientEquivalence[];
  /** Units allowed for this ingredient; a unit may be allowed without an equivalence
   *  (presence alone, never a quantity). */
  allowedUnitIds?: readonly string[];
  /** Per-ingredient written-form aliases (D5 N3): lookup key of a recipe-line form → an
   *  EXISTING registry unit id (e.g. `"baguette": "piece"`). Never a factor, never a new
   *  unit — the target must exist in the registry (the resolver ignores dead targets). */
  unitAliases?: Readonly<Record<string, string>>;
}

/** D5 N1/N2 reading rule (chef arbitrage 28/11): a parenthesised qualifier at the END of a
 *  written form ("g (blanc ou cuisse)", "pièce (frites)", "L (friture)") is a descriptive
 *  complement — ignored by the resolver, never converted, never invented into a unit. The
 *  displayed descriptor stays verbatim in the recipe; only the UNIT resolution strips it. */
export function stripUnitQualifier(form: string): string {
  const trimmed = form.trim();
  const match = /^(.*)\s*\([^()]*\)\s*$/.exec(trimmed);
  // Only a TRAILING qualifier is descriptive: a form that is entirely parenthesised, or a
  // real unit id, comes out unchanged (and a stripped empty result is never returned).
  if (!match) return trimmed;
  const stripped = match[1].trim();
  return stripped === '' ? trimmed : stripped;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const isId = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

const positiveFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

const ACCURACIES: readonly EquivalenceAccuracy[] = ['exact', 'estimated'];

/** Re-reads an equivalence from outside (database, import); null when invalid. */
export function parseIngredientEquivalence(raw: unknown): IngredientEquivalence | null {
  if (!isObject(raw) || !isId(raw.unitId) || !positiveFinite(raw.referenceUnitsPerUnit)) return null;
  if (!ACCURACIES.includes(raw.accuracy as EquivalenceAccuracy)) return null;
  const note = text(raw.note);
  return {
    unitId: raw.unitId,
    referenceUnitsPerUnit: raw.referenceUnitsPerUnit,
    accuracy: raw.accuracy as EquivalenceAccuracy,
    ...(note ? { note } : {}),
  };
}

/**
 * Re-reads a conversion context from outside (database, import, device copy); null when
 * invalid. Coherence rules: at most one equivalence per unit (first wins, later
 * duplicates are dropped rather than silently merged); equivalences require a
 * reference — without `referenceUnitId` an equivalence is rejected outright.
 * Allowed units are trimmed, de-duplicated, and never forced to carry an equivalence.
 */
export function parseIngredientConversionContext(raw: unknown): IngredientConversionContext | null {
  if (!isObject(raw) || !isId(raw.ingredientId)) return null;
  const referenceUnitId = text(raw.referenceUnitId) || undefined;
  const equivalences: IngredientEquivalence[] = [];
  const seenUnits = new Set<string>();
  if (raw.equivalences !== undefined && !Array.isArray(raw.equivalences)) return null;
  for (const item of raw.equivalences ?? []) {
    const equivalence = parseIngredientEquivalence(item);
    if (!equivalence) return null;
    if (seenUnits.has(equivalence.unitId)) continue;
    seenUnits.add(equivalence.unitId);
    equivalences.push(equivalence);
  }
  if (equivalences.length > 0 && !referenceUnitId) return null;
  let allowedUnitIds: string[] | undefined;
  if (raw.allowedUnitIds !== undefined) {
    if (!Array.isArray(raw.allowedUnitIds)) return null;
    const seen = new Set<string>();
    allowedUnitIds = [];
    for (const v of raw.allowedUnitIds) {
      const id = text(v);
      if (id && !seen.has(id)) {
        seen.add(id);
        allowedUnitIds.push(id);
      }
    }
  }
  return {
    ingredientId: raw.ingredientId,
    ...(referenceUnitId ? { referenceUnitId } : {}),
    equivalences,
    ...(allowedUnitIds ? { allowedUnitIds } : {}),
  };
}

/**
 * The single mode decision of the availability analysis (lot F2-L2-d): quantitative
 * analysis is allowed only for an ingredient with a reference unit. Presence-only
 * analysis is always allowed. No conversion result can change this decision.
 */
export function quantitativeAnalysisAllowed(context: IngredientConversionContext): boolean {
  return context.referenceUnitId !== undefined && context.referenceUnitId.trim() !== '';
}

/** The equivalence of one unit for this ingredient, or null (at most one per couple). */
export function equivalenceFor(context: IngredientConversionContext, unitId: string): IngredientEquivalence | null {
  return context.equivalences.find((equivalence) => equivalence.unitId === unitId) ?? null;
}
