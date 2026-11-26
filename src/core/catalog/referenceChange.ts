/**
 * Protected change of an ingredient's conversion reference unit (lot F2-L2-b,
 * chef-validated guarantees): the reference is the unit every configured equivalence of
 * the ingredient is relative to — changing it changes the MEANING of every factor.
 * Nothing may be silently recomputed or invented, so the change is protected:
 * - a preview states exactly which configured equivalences become unusable;
 * - applying it refuses unless the losses are confirmed explicitly;
 * - the next reference must resolve to a genuine central-registry unit (exact FK,
 *   never approximate);
 * - the caller persists the audit record produced here (one place, the chef reads it).
 */

import type { Ingredient } from './types';
import { unitRelationFactor, type RegistryUnitLookup } from '../units';

/** One configured equivalence, as stored (`ingredient_units`). */
export interface ConfiguredEquivalence {
  unitId: string;
  referenceUnitsPerUnit: number;
  accuracy: 'exact' | 'estimated';
  note?: string;
}

/** What a reference change would do, before anything is written. */
export interface ReferenceChangePreview {
  ingredientId: string;
  previousReference: string | null;
  nextReference: string;
  /** Whether anything changes at all (same reference = no-op). */
  changed: boolean;
  /** Equivalences whose factor was relative to the previous reference: unusable after. */
  invalidated: readonly ConfiguredEquivalence[];
  /** Unchanged (zero unless the reference stays the same). */
  kept: readonly ConfiguredEquivalence[];
}

/** Rejection reasons of a reference change — codes the interface translates. */
export type ReferenceChangeRefusal = 'no-change' | 'unknown-reference' | 'unconfirmed-losses' | 'invalid-reference';

const resolves = (value: string, lookup: RegistryUnitLookup): string | null =>
  lookup.byId(value)?.id ?? lookup.byToken(value)?.id ?? null;

/** Previews the change; null = the next reference is unknown to the registry (refusal,
 *  nothing invented). An invalid (empty) reference is refused as well. */
export function previewReferenceChange(
  ingredient: Pick<Ingredient, 'id' | 'conversion_reference_unit_id'>,
  nextReference: string,
  equivalences: readonly ConfiguredEquivalence[],
  lookup: RegistryUnitLookup
): ReferenceChangePreview | null {
  const next = nextReference.trim();
  if (next === '') return null;
  const resolved = resolves(next, lookup);
  if (resolved === null) return null;
  const previous = ingredient.conversion_reference_unit_id ?? null;
  const changed = previous !== resolved;
  return {
    ingredientId: ingredient.id,
    previousReference: previous,
    nextReference: resolved,
    changed,
    invalidated: changed ? [...equivalences] : [],
    kept: changed ? [] : [...equivalences],
  };
}

/** Audit record of one applied change: produced by the core, persisted by the caller. */
export interface ReferenceChangeAudit {
  ingredient_id: string;
  previous_reference: string | null;
  next_reference: string;
  /** Unit ids whose configured equivalences were dropped (never recomputed). */
  invalidated_unit_ids: readonly string[];
  /** Unit ids whose equivalence was CONVERTED automatically (chef rule § 6: when the
   *  old and the new reference relate through an exact standard path, the factor is
   *  recalculated — the value and its meaning are preserved, nothing is invented). */
  converted_unit_ids: readonly string[];
  /** ISO 8601 instant, injected (pure domain: the clock is never read here). */
  changed_at: string;
}

export type ReferenceChangeResult =
  | { ok: true; ingredient: Ingredient; equivalences: readonly ConfiguredEquivalence[]; audit: ReferenceChangeAudit }
  | { ok: false; reason: ReferenceChangeRefusal };

/**
 * Applies the protected change. Guarantees:
 * - the next reference resolves exactly against the registry (never approximated);
 * - a same-reference request is refused (`no-change`) — nothing is written for nothing;
 * - an equivalence is CONVERTED automatically when an exact standard path links the old
 *   and the new reference (the factor is recalculated, the meaning preserved); when no
 *   exact path exists, the equivalence is dropped ONLY with an explicit confirmation —
 *   never silently reinterpreted; every other refusal stops the whole change before
 *   anything is written;
 * - the audit record is produced atomically with the new state (the caller writes both
 *   together — one place, one review trail).
 */
export function applyReferenceChange(
  ingredient: Ingredient,
  nextReference: string,
  equivalences: readonly ConfiguredEquivalence[],
  options: {
    lookup: RegistryUnitLookup;
    /** Explicit confirmation that the invalidated equivalences are dropped. */
    confirmLosses: boolean;
    /** ISO 8601 instant, injected by the caller. */
    now: string;
  }
): ReferenceChangeResult {
  const preview = previewReferenceChange(ingredient, nextReference, equivalences, options.lookup);
  if (preview === null) return { ok: false, reason: 'unknown-reference' };
  if (!preview.changed) return { ok: false, reason: 'no-change' };
  // Chef rule § 6: an equivalence is CONVERTED automatically when the previous and the
  // next reference relate through an exact standard path (identity or an established
  // standard factor); it is dropped ONLY when no exact path exists — and dropping
  // requires an explicit confirmation. Nothing is ever reinterpreted silently.
  const converted: ConfiguredEquivalence[] = [];
  const invalidated: ConfiguredEquivalence[] = [];
  if (preview.previousReference) {
    // The old factor counts units of the OLD reference per unit; in the NEW reference the
    // same unit is worth (old factor × oldReference→newReference factor).
    const referenceFactor = unitRelationFactor(preview.previousReference, preview.nextReference, options.lookup);
    for (const equivalence of preview.invalidated) {
      const convertedFactor =
        referenceFactor !== null && Number.isFinite(referenceFactor) && referenceFactor > 0
          ? equivalence.referenceUnitsPerUnit * referenceFactor
          : null;
      if (convertedFactor !== null) {
        converted.push({ ...equivalence, referenceUnitsPerUnit: convertedFactor });
      } else {
        invalidated.push(equivalence);
      }
    }
  } else {
    // No previous reference: the equivalences were not configured relative to any
    // reference — they are re-attached to the new one unchanged (nothing was lost).
    converted.push(...equivalences);
  }
  if (invalidated.length > 0 && !options.confirmLosses) return { ok: false, reason: 'unconfirmed-losses' };
  const { conversion_reference_unit_id: _previous, ...rest } = ingredient;
  return {
    ok: true,
    ingredient: { ...rest, conversion_reference_unit_id: preview.nextReference },
    equivalences: converted,
    audit: {
      ingredient_id: ingredient.id,
      previous_reference: preview.previousReference,
      next_reference: preview.nextReference,
      invalidated_unit_ids: invalidated.map((equivalence) => equivalence.unitId),
      converted_unit_ids: converted.map((equivalence) => equivalence.unitId),
      changed_at: options.now,
    },
  };
}
