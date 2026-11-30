/**
 * Migration of the region ids to GLOBAL uniqueness (chef decision 26/11, Option 2 — the
 * model is corrected rather than a sweep-local composite id). Re-runnable and resumable:
 * - the plan is computed by the PURE core (`planRegionIds`, symmetric rule: a region id
 *   used by 2+ countries is QUALIFIED `<country>_<regionId>` in every holder);
 * - the plan is PERSISTED once (collection `migration_region_ids`, one document per
 *   correspondence line) — the explicit old_id → new_id record the chef required; a
 *   re-run reuses it or finds nothing left to change (convergence);
 * - the countries are rewritten ATOMICALLY per document (`transact`): an interruption
 *   leaves some countries migrated, a re-run converges — global uniqueness always ends
 *   up holding (the last id holder may keep its original id, still unique);
 * - the stored user ADDRESSES are remapped through the plan (country + region reference);
 * - the region NAMES are never touched (only the identity moves) and NOTHING is
 *   overwritten arbitrarily: an unresolvable qualified id is reported, never invented.
 */

import type { DataStore } from '../storage/types';
import { applyRegionIdPlan, planRegionIds, type CountryRecord, type RegionIdPlan } from '../../src/core/accounts';
import { parseStoredCountry } from '../../src/core/accounts/countries';

/** Id of one persisted correspondence line (deterministic, one per country + old id). */
const planDocId = (country: string, oldId: string): string => `${country}_${oldId}`;

export interface RegionIdMigrationReport {
  countriesRead: number;
  /** Correspondence lines persisted this run (0 when the plan already existed). */
  planEntriesPersisted: number;
  countriesRewritten: number;
  regionsRenamed: number;
  /** User profile addresses remapped (country + old region id → new id). */
  addressesRemapped: number;
  /** Qualified ids the plan could not apply (reported, never resolved automatically). */
  unresolvable: string[];
  /** Verification: an id still used by 2+ countries after the run (MUST be empty). */
  remainingCollisions: string[];
}

const readAllCountries = async (store: DataStore): Promise<Record<string, unknown>[]> => {
  const ids = await store.ids('countries');
  const docs: Record<string, unknown>[] = [];
  for (const id of ids) {
    const doc = await store.get('countries', id);
    if (doc && doc.deleted !== true) docs.push(doc);
  }
  return docs;
};

const persistPlan = async (store: DataStore, plan: RegionIdPlan, report: RegionIdMigrationReport) => {
  for (const entry of plan.entries) {
    const id = planDocId(entry.country, entry.old_id);
    const existing = await store.get('migration_region_ids', id);
    if (existing) continue; // the correspondence already stands (idempotent, resumable)
    await store.put('migration_region_ids', id, {
      id,
      country: entry.country,
      old_id: entry.old_id,
      new_id: entry.new_id,
    });
    report.planEntriesPersisted++;
  }
  report.unresolvable.push(...plan.unresolvable.map((u) => `${u.country}/${u.old_id}: ${u.reason}`));
};

/** Rebuilds the plan from the persisted correspondence when it exists (resumption). */
const planFromPersistence = async (
  store: DataStore,
  countries: readonly CountryRecord[],
  report: RegionIdMigrationReport
): Promise<RegionIdPlan> => {
  const entries: RegionIdPlan['entries'] = [];
  for (const id of await store.ids('migration_region_ids')) {
    const doc = await store.get('migration_region_ids', id);
    if (doc && doc.deleted !== true)
      entries.push({ country: String(doc.country), old_id: String(doc.old_id), new_id: String(doc.new_id) });
  }
  if (entries.length > 0) return { entries, unresolvable: [] };
  const plan = planRegionIds(countries);
  await persistPlan(store, plan, report);
  return plan;
};

/** Runs the migration on the given store. Re-runnable: a converged run writes nothing. */
export async function migrateRegionIds(store: DataStore): Promise<RegionIdMigrationReport> {
  const report: RegionIdMigrationReport = {
    countriesRead: 0,
    planEntriesPersisted: 0,
    countriesRewritten: 0,
    regionsRenamed: 0,
    addressesRemapped: 0,
    unresolvable: [],
    remainingCollisions: [],
  };

  const rawCountries = await readAllCountries(store);
  report.countriesRead = rawCountries.length;
  // The plan works on the RAW regions (never lose a country whose id is merely colliding):
  const countries: CountryRecord[] = rawCountries.map((raw) => {
    const parsed = parseStoredCountry(raw);
    return (parsed ?? { ...raw, regions: (raw.regions as CountryRecord['regions']) ?? [] }) as CountryRecord;
  });
  const plan = await planFromPersistence(store, countries, report);

  // 1. Rewrite the countries atomically, one by one (resumable).
  for (const raw of rawCountries) {
    const id = String(raw.id);
    const next = applyRegionIdPlan(countries.find((c) => c.id === id) as CountryRecord, plan);
    const before = countries.find((c) => c.id === id) as CountryRecord;
    const renamed = before.regions.filter((r, i) => next.regions[i] && next.regions[i].id !== r.id).length;
    if (renamed === 0) continue;
    await store.transact('countries', id, (current) => ({
      next: { ...current, regions: next.regions as unknown as Record<string, unknown>[] },
      result: null,
    }));
    report.countriesRewritten++;
    report.regionsRenamed += renamed;
  }

  // 2. Remap the stored user addresses (country + region reference).
  const planLookup = new Map(plan.entries.map((e) => [`${e.country}:${e.old_id}`, e.new_id]));
  for (const userId of await store.ids('users')) {
    const user = await store.get('users', userId);
    if (!user || user.deleted === true) continue;
    const address = user.address as { country?: unknown; region?: unknown } | undefined;
    if (!address || typeof address.country !== 'string' || typeof address.region !== 'string') continue;
    const newId =
      planLookup.get(`${address.country.toUpperCase()}:${address.region}`) ??
      planLookup.get(`${address.country}:${address.region}`);
    if (!newId || newId === address.region) continue;
    await store.transact('users', userId, (current) => ({
      next: { ...current, address: { ...address, region: newId } },
      result: null,
    }));
    report.addressesRemapped++;
  }

  // 3. Verify: NO region id may still be used by two countries.
  const fresh = await readAllCountries(store);
  const usage = new Map<string, string[]>();
  for (const raw of fresh) {
    const regions = (raw.regions as { id?: unknown }[] | undefined) ?? [];
    for (const r of regions)
      if (typeof r.id === 'string') {
        const holders = usage.get(r.id) ?? [];
        holders.push(String(raw.id));
        usage.set(r.id, holders);
      }
  }
  for (const [id, holders] of usage)
    if (holders.length > 1) report.remainingCollisions.push(`${id}: ${holders.join(',')}`);

  return report;
}
