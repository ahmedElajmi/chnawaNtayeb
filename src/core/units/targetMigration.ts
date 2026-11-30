/**
 * Migration planning toward the TARGET unit registry (chef order 26/11 — pure rules,
 * no storage): matches every legacy unit document against the VALIDATED correspondence
 * (`unitCorrespondence.ts`), decides the target identity of each unit, and reports —
 * never resolves silently — everything the chef must decide:
 *
 * - a legacy unit whose id AND label match no correspondence line (a custom unit the
 *   super admin created) is UNRESOLVABLE: its target code is never invented;
 * - a factor divergence between the code in force (correspondence) and the persisted
 *   document is reported verbatim (the chef framework: no factor is modified without a
 *   documented justification);
 * - the ids are NOT assigned here: the migration generates the `UNT_`/`DIM_` ids at
 *   application (centralized generator, storage-uniqueness) and keeps the DURABLE
 *   correspondence `old_id → new_id` as a migration artifact — never an alias, never a
 *   regenerated id for an already-migrated unit (idempotence).
 */

import { UNIT_CORRESPONDENCE, correspondenceOfLabel, type UnitCorrespondence } from './unitCorrespondence';
import { unitIdFromLabel, type UnitInfo } from './info';

export interface UnitMigrationMatch {
  /** Legacy document id (the slug referenced by the current data). */
  unit_id: string;
  /** Legacy label, verbatim. */
  label: string;
  /** The validated correspondence line this unit resolves to. */
  target: UnitCorrespondence;
  /** How the unit was matched (id first, then the normalized label). */
  matchedBy: 'id' | 'label';
  /** True when the persisted factor differs from the correspondence (reported, never requalified). */
  factorDivergence?: { persisted: number; validated: number } | null;
  /** True when the persisted dimension differs from the correspondence (reported). */
  dimensionDivergence?: { persisted: string | undefined; validated: string | null } | null;
}

export interface UnitMigrationUnresolvable {
  unit_id: string;
  label: string;
  /** Why the plan cannot decide (reported to the chef, the document is kept verbatim). */
  reason: string;
}

export interface UnitMigrationPlan {
  matches: UnitMigrationMatch[];
  unresolvable: UnitMigrationUnresolvable[];
  /** Correspondence lines matched by NO legacy unit (declared but unused). */
  unusedCorrespondence: string[];
}

/** Builds the deterministic migration plan from the legacy documents. */
export function planUnitMigration(units: readonly UnitInfo[]): UnitMigrationPlan {
  const plan: UnitMigrationPlan = { matches: [], unresolvable: [], unusedCorrespondence: [] };
  const usedCodes = new Set<string>();

  for (const unit of units) {
    const byLabel = correspondenceOfLabel(unit.label);
    const byId = UNIT_CORRESPONDENCE.find((line) => unitIdFromLabel(line.label) === unit.id);
    const line = byLabel ?? byId;
    if (!line) {
      // A custom unit (no correspondence line): its target identity waits for the chef —
      // the plan never invents a code, the document is kept verbatim.
      plan.unresolvable.push({ unit_id: unit.id, label: unit.label, reason: 'no-correspondence-line' });
      continue;
    }
    if (usedCodes.has(line.code)) {
      plan.unresolvable.push({ unit_id: unit.id, label: unit.label, reason: `code-${line.code}-already-matched` });
      continue;
    }
    usedCodes.add(line.code);
    const factorDivergence =
      unit.factor_to_base !== undefined && line.baseFactor !== null && unit.factor_to_base !== line.baseFactor
        ? { persisted: unit.factor_to_base, validated: line.baseFactor }
        : null;
    const dimensionDivergence =
      unit.dimension !== undefined && line.dimension !== null && unit.dimension.toUpperCase() !== line.dimension
        ? { persisted: unit.dimension, validated: line.dimension }
        : null;
    plan.matches.push({
      unit_id: unit.id,
      label: unit.label,
      target: line,
      matchedBy: byLabel ? 'label' : 'id',
      factorDivergence,
      dimensionDivergence,
    });
  }

  plan.matches.sort((a, b) => a.unit_id.localeCompare(b.unit_id));
  plan.unresolvable.sort((a, b) => a.unit_id.localeCompare(b.unit_id));
  plan.unusedCorrespondence = UNIT_CORRESPONDENCE.filter((l) => !usedCodes.has(l.code)).map((l) => l.code);
  return plan;
}

/**
 * Idempotence guard of the migration: an ALREADY-MIGRATED unit (its durable
 * correspondence artifact names a `UNT_…` id) is NEVER regenerated — the plan is only
 * built for the legacy documents still in slug form.
 */
export const isAlreadyMigrated = (unitId: string): boolean => unitId.startsWith('UNT_');
