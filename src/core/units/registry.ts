/**
 * CT-A2 — central unit registry contract (F2 operational plan § 3, validated by the
 * chef, frozen before the parallel lanes start). The persisted registry itself is
 * lot F2-L2-a (collections + migrations M1); this file freezes the interface every
 * lane codes against, plus the in-memory implementation and the integrity rules
 * (C3: one base unit per dimension, base factor exactly 1, positive finite factors,
 * aliases unique after normalization; C4: referenced units are deactivated, never
 * deleted — ids are create-only and historical ids stay resolvable).
 *
 * Unit classification (chef correction validated before GO — three classes, never
 * merged):
 * - **physical standard units**: dimension `mass` (base g) or `volume` (base ml),
 *   with their exact factor to the base — including volume units whose standard
 *   factor is not established yet (a spoon is a volume unit without a factor:
 *   `standardFactor` returns null for it, its mass conversion is always
 *   ingredient-specific, never derived from the volume nature alone);
 * - **counted / commercial units**: no dimension, no standard factor to g or ml
 *   (pièce, botte, boîte…) — their quantitative equivalences belong to the
 *   ingredient (CT-A1);
 * - the ambiguous label « c.à.s / L » is no quantitative unit at all (presence only,
 *   until a manual determination) — it simply never appears as a unit record.
 *
 * Identity rule (chef correction validated before GO): every known unit — dimensioned
 * or not, active or deactivated — is convertible to itself with the exact factor 1.
 * `active` is a configuration guard (a deactivated unit is not proposed for new
 * configurations), never a conversion guard: historical data stays resolvable.
 *
 * Pure TypeScript: no SDK, no platform access. The lookup reads records prepared by
 * the caller; `validateUnitRegistry` checks the integrity rules before building.
 */

import { UNIT_DIMENSIONS, UNIT_ID_PATTERN, unitLookupKey, type UnitDimension } from './info';

/** Re-exported from its single home (`info.ts`, unit concepts): the physical dimensions of
 *  the registry — two standard dimensions only, counted units carry none. */
export type { UnitDimension };
export { UNIT_DIMENSIONS };

/** One unit of the central registry, as the conversion contracts see it. */
export interface UnitRecord {
  /** Immutable id (create-only; deactivated units keep theirs — C4). */
  id: string;
  /** Physical dimension; absent for counted/commercial units. */
  dimension?: UnitDimension;
  /** Exact factor to the dimension base (g or ml); the base unit itself is 1.
   *  Absent when no standard factor is established (spoons until declared). */
  factorToBase?: number;
  /** False = deactivated (kept for history, never proposed for configuration). */
  active: boolean;
}

/** One alias of the registry: a written form resolving to a unit id. */
export interface RegistryUnitAlias {
  alias: string;
  unitId: string;
}

/**
 * The registry as the conversion service sees it. Token resolution uses
 * `unitLookupKey` (case, spacing and trim insensitive) over aliases and ids.
 */
export interface RegistryUnitLookup {
  byId(id: string): UnitRecord | null;
  byToken(token: string): UnitRecord | null;
  /** Exact factor from one known unit to another (1 unit of `fromUnitId` = `factor`
   *  units of `toUnitId`). Identity: `{ factor: 1 }` for every known unit. Null when
   *  a unit is unknown, when a dimension is missing or when the dimensions differ. */
  standardFactor(fromUnitId: string, toUnitId: string): { factor: number } | null;
}

/** Factor converting one quantity written in unit `from` into unit `to`, or null when no
 *  exact path exists (unknown unit on either side, incompatible dimensions, or no
 *  established standard factor). Both values may be an id OR a written label/alias — the
 *  lookup resolves both (identity rule: same resolved unit = exact factor 1). Used by the
 *  quantitative consumers (costs, budgets) so a slug id and its label never diverge. */
export function unitRelationFactor(from: string, to: string, lookup: RegistryUnitLookup): number | null {
  const a = lookup.byId(from) ?? lookup.byToken(from);
  const b = lookup.byId(to) ?? lookup.byToken(to);
  if (!a || !b) return null;
  return lookup.standardFactor(a.id, b.id)?.factor ?? null;
}

const DIMENSIONS = UNIT_DIMENSIONS;

/** One integrity problem of a registry candidate (field + explicit kind, translated by the interface). */
export type RegistryProblem =
  | {
      field: 'unit';
      id?: string;
      problem:
        | 'invalid-id'
        | 'duplicate-id'
        | 'factor-without-dimension'
        | 'factor-not-positive-finite'
        | 'unknown-dimension'
        | 'base-not-unique';
    }
  | { field: 'alias'; alias?: string; problem: 'duplicate-alias' | 'alias-unknown-unit' | 'alias-empty' };

/**
 * Integrity rules of a registry candidate (C3/C4):
 * - unit ids valid and unique (the common id guarantee, checked here too);
 * - a factor requires a dimension, and every factor is positive and finite;
 * - exactly one base unit (factor 1) per dimension;
 * - aliases non-empty, unique after normalization, pointing at a known unit.
 */
export function validateUnitRegistry(
  units: readonly UnitRecord[],
  aliases: readonly RegistryUnitAlias[]
): RegistryProblem[] {
  const problems: RegistryProblem[] = [];
  const seenIds = new Set<string>();
  const baseOfDimension = new Map<UnitDimension, string>();
  for (const unit of units) {
    if (!UNIT_ID_PATTERN.test(unit.id)) {
      problems.push({ field: 'unit', id: unit.id, problem: 'invalid-id' });
      continue;
    }
    if (seenIds.has(unit.id)) {
      problems.push({ field: 'unit', id: unit.id, problem: 'duplicate-id' });
      continue;
    }
    seenIds.add(unit.id);
    if (unit.factorToBase !== undefined) {
      if (!unit.dimension) {
        problems.push({ field: 'unit', id: unit.id, problem: 'factor-without-dimension' });
      } else if (!(Number.isFinite(unit.factorToBase) && unit.factorToBase > 0)) {
        problems.push({ field: 'unit', id: unit.id, problem: 'factor-not-positive-finite' });
      }
    }
    if (unit.dimension && !DIMENSIONS.includes(unit.dimension)) {
      problems.push({ field: 'unit', id: unit.id, problem: 'unknown-dimension' });
    }
    if (unit.dimension && unit.factorToBase === 1) {
      const existing = baseOfDimension.get(unit.dimension);
      if (existing) {
        problems.push({ field: 'unit', id: unit.id, problem: 'base-not-unique' });
      } else {
        baseOfDimension.set(unit.dimension, unit.id);
      }
    }
  }
  const seenAliases = new Set<string>();
  for (const alias of aliases) {
    const key = unitLookupKey(alias.alias);
    if (!key) {
      problems.push({ field: 'alias', alias: alias.alias, problem: 'alias-empty' });
      continue;
    }
    if (seenAliases.has(key)) {
      problems.push({ field: 'alias', alias: alias.alias, problem: 'duplicate-alias' });
      continue;
    }
    seenAliases.add(key);
    if (!seenIds.has(alias.unitId)) {
      problems.push({ field: 'alias', alias: alias.alias, problem: 'alias-unknown-unit' });
    }
  }
  return problems;
}

/**
 * In-memory implementation of the contract, built from validated records and aliases.
 * Pure: instances are created per use and never share state (same rule as the F2-L1
 * conversion table).
 */
export function createMemoryRegistry(
  units: readonly UnitRecord[],
  aliases: readonly RegistryUnitAlias[]
): RegistryUnitLookup {
  const byIdMap = new Map(units.map((unit) => [unit.id, unit]));
  const byTokenMap = new Map<string, UnitRecord>();
  for (const unit of units) byTokenMap.set(unitLookupKey(unit.id), unit);
  for (const alias of aliases) {
    // Aliases are validated by `validateUnitRegistry` before building; unknown targets are skipped defensively.
    const unit = byIdMap.get(alias.unitId);
    if (unit) byTokenMap.set(unitLookupKey(alias.alias), unit);
  }
  return {
    byId: (id) => byIdMap.get(id) ?? null,
    byToken: (token) => byTokenMap.get(unitLookupKey(token)) ?? null,
    standardFactor(fromUnitId, toUnitId) {
      const from = byIdMap.get(fromUnitId);
      const to = byIdMap.get(toUnitId);
      if (!from || !to) return null;
      // Identity rule: every known unit converts to itself with the exact factor 1.
      if (from.id === to.id) return { factor: 1 };
      if (!from.dimension || !to.dimension || from.dimension !== to.dimension) return null;
      if (from.factorToBase === undefined || to.factorToBase === undefined) return null;
      return { factor: from.factorToBase / to.factorToBase };
    },
  };
}
