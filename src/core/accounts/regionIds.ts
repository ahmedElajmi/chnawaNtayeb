/**
 * Migration planning of the GLOBAL uniqueness of region ids (chef decision 26/11,
 * Option 2 — the model is corrected rather than a sweep-local composite id). Pure rules:
 *
 * DETERMINISTIC RULE: a region id used by TWO OR MORE countries is ambiguous — EVERY
 * country holding it receives a QUALIFIED id `<country>_<regionId>` (lowercase, the
 * country ids are uppercase in the data), whatever the run order; a region id used by
 * exactly one country keeps its id. The plan is the EXPLICIT correspondence
 * (old_id → new_id per country) the migration applies and persists.
 *
 * No ambiguity is ever resolved by overwriting or by an arbitrary choice: a qualified id
 * that would collide with another region id or exceed the shape limit is reported as
 * unresolvable — the chef decides, the parser never invents.
 */

import type { CountryRecord } from './types';

/** One correspondence line: the region of `country` changes `old_id` → `new_id`. */
export interface RegionIdPlanEntry {
  country: string;
  old_id: string;
  new_id: string;
}

export interface RegionIdPlan {
  entries: RegionIdPlanEntry[];
  /** Qualified ids that could not be applied (collision with another region id or shape) —
   *  never resolved automatically; the countries holding them are left untouched. */
  unresolvable: { country: string; old_id: string; new_id: string; reason: string }[];
}

const REGION_ID_PATTERN = /^[a-z0-9_-]{1,40}$/;

/**
 * Builds the migration plan from the CURRENT countries data. Deterministic and
 * order-independent: running it twice (or after a partial application) either finds
 * nothing left to change (convergence) or the same correspondence.
 */
export function planRegionIds(countries: readonly CountryRecord[]): RegionIdPlan {
  const usage = new Map<string, string[]>();
  for (const country of countries)
    for (const region of country.regions) {
      const holders = usage.get(region.id) ?? [];
      holders.push(country.id);
      usage.set(region.id, holders);
    }

  const plan: RegionIdPlan = { entries: [], unresolvable: [] };
  // The ids the plan produces and keeps (existing + new), for the collision check:
  const taken = new Map<string, string>(); // id → holding country
  for (const [id, holders] of usage) if (holders.length === 1) taken.set(id, holders[0]);

  for (const [id, holders] of usage) {
    if (holders.length < 2) continue; // unique: nothing to do
    for (const country of holders) {
      const candidate = `${country.toLowerCase()}_${id}`;
      const reason = !REGION_ID_PATTERN.test(candidate)
        ? 'shape'
        : taken.has(candidate) && taken.get(candidate) !== country
          ? 'collision'
          : '';
      if (reason) {
        plan.unresolvable.push({ country, old_id: id, new_id: candidate, reason });
        continue;
      }
      taken.set(candidate, country);
      plan.entries.push({ country, old_id: id, new_id: candidate });
    }
  }
  plan.entries.sort((a, b) => a.country.localeCompare(b.country) || a.old_id.localeCompare(b.old_id));
  return plan;
}

/** The plan entries of ONE country, indexed by old id. */
export function planForCountry(plan: RegionIdPlan, country: string): Map<string, string> {
  return new Map(plan.entries.filter((e) => e.country === country).map((e) => [e.old_id, e.new_id]));
}

/**
 * Applies the plan to one country's data (pure): the colliding regions take their new id,
 * the others are untouched; the NAMES are never touched (only the identity moves).
 */
export function applyRegionIdPlan(country: CountryRecord, plan: RegionIdPlan): CountryRecord {
  const mapping = planForCountry(plan, country.id);
  if (mapping.size === 0) return country;
  return {
    ...country,
    regions: country.regions.map((r) => (mapping.has(r.id) ? { ...r, id: mapping.get(r.id) as string } : r)),
  };
}

/** Remaps a stored address region reference through the plan (null = no change needed). */
export function remapAddressRegion(country: string, region: string, plan: RegionIdPlan): string | null {
  const entry = plan.entries.find((e) => e.country === country && e.old_id === region);
  return entry ? entry.new_id : null;
}
