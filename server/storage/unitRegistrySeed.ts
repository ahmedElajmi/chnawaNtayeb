/**
 * Migration M1 (lot F2-L2-a, chef arbitrage): creation and seeding of the central unit
 * registry. Responsibility EXCLUSIVE of this module: the `unit_dimensions`,
 * `unit_aliases` documents and the registry FIELDS of the `units` documents — nothing
 * else (M2 handles the ingredient references, M3 the stock DLC/DDM removal).
 *
 * Seed source: `deriveUnitRegistrySeed()` (core) — a derivation of the code the app
 * already knows (factor tables, built-in options, catalog purchase labels), never
 * invented values (chef arbitrage). The merge with the EXISTING `units` documents keeps
 * their ids and their editorial content (descriptions, kinds) untouched: the seed only
 * FILLS the missing registry fields (dimension, factor_to_base, active) and CREATES the
 * units missing from the collection (described with an empty description — a unit exists
 * for the conversion, the description is the super admin's supply, never a default text).
 *
 * Re-runnable without damage: every step checks before writing, a fully seeded registry
 * is a no-op (same documents, same revisions). Deterministic: the seed ids are slugs of
 * the labels; an existing unit matches by id first, then by normalized label key
 * (arbitrage 3: existing ids and references preserved).
 */

import type { DataStore } from './types';
import {
  deriveUnitRegistrySeed,
  registryRecordOf,
  unitIdFromLabel,
  unitLookupKey,
  type UnitInfo,
} from '../../src/core/units';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The two dimensions of the registry, with their French reference labels (the derja and
 *  Arabic labels are the backoffice's supply — possibly empty, never invented). */
const DIMENSION_SEED: readonly { id: 'mass' | 'volume'; label_fr: string }[] = [
  { id: 'mass', label_fr: 'Masse' },
  { id: 'volume', label_fr: 'Volume' },
];

/** Result counts, for the M1 evidence report (tests and pre-merge dossier). */
export interface UnitRegistrySeedResult {
  dimensionsCreated: number;
  unitsCreated: number;
  unitsEnriched: number;
  aliasesCreated: number;
}

/**
 * Seeds the registry once. Idempotent: call it at every startup, it writes only what is
 * missing. Every read is tolerant (an invalid document is skipped, never blocking).
 */
export async function seedUnitRegistry(store: DataStore): Promise<UnitRegistrySeedResult> {
  const seed = deriveUnitRegistrySeed();
  const result: UnitRegistrySeedResult = {
    dimensionsCreated: 0,
    unitsCreated: 0,
    unitsEnriched: 0,
    aliasesCreated: 0,
  };

  // 1. Dimensions: created once, never rewritten (the labels may be localized afterwards).
  for (const dimension of DIMENSION_SEED) {
    const existing = await store.get('unit_dimensions', dimension.id);
    if (existing && isObject(existing) && existing.deleted !== true) continue;
    await store.put('unit_dimensions', dimension.id, {
      id: dimension.id,
      label_fr: dimension.label_fr,
      label_derja: '',
      label_ar: '',
      revision: 1,
    });
    result.dimensionsCreated += 1;
  }

  // 2. Units: the existing documents keep their ids and content; the seed fills the
  //    missing registry fields and creates the missing units (empty description).
  const existingUnits: Record<string, unknown>[] = [];
  for (const id of await store.ids('units')) {
    const doc = await store.get('units', id);
    if (doc && doc.deleted !== true) existingUnits.push(doc);
  }
  const byId = new Map<string, Record<string, unknown>>(
    existingUnits.map((doc): [string, Record<string, unknown>] => [String(doc.id), doc])
  );
  const byLabelKey = new Map<string, Record<string, unknown>>(
    existingUnits
      .map((doc): [string, Record<string, unknown>] => [unitLookupKey(String(doc.label ?? '')), doc])
      .filter(([key]) => key !== '')
  );

  for (const entry of seed.units) {
    const match = byId.get(entry.record.id) ?? byLabelKey.get(unitLookupKey(entry.label)) ?? null;
    if (match) {
      const id = String(match.id);
      const patch: Record<string, unknown> = {};
      if (match.dimension === undefined && entry.record.dimension) patch.dimension = entry.record.dimension;
      if (match.factor_to_base === undefined && entry.record.factorToBase !== undefined)
        patch.factor_to_base = entry.record.factorToBase;
      if (match.active === undefined && entry.record.active !== undefined) patch.active = entry.record.active;
      if (Object.keys(patch).length > 0) {
        await store.put('units', id, { ...match, ...patch });
        result.unitsEnriched += 1;
      }
      continue;
    }
    // A missing unit is created from the seed: label, kind and registry fields; the
    // description stays empty (the super admin describes it — never a default text).
    const kind = entry.record.dimension ?? 'count';
    await store.put('units', entry.record.id, {
      id: entry.record.id,
      label: entry.label,
      kind,
      description_fr: '',
      description_derja: '',
      description_ar: '',
      ...(entry.record.dimension ? { dimension: entry.record.dimension } : {}),
      ...(entry.record.factorToBase !== undefined ? { factor_to_base: entry.record.factorToBase } : {}),
      active: true,
      revision: 1,
    });
    result.unitsCreated += 1;
  }

  // 3. Aliases: created once; an alias id is the slug of the written form, so an existing
  //    alias (same id or same normalized key) is never duplicated (C3).
  const existingAliases: Record<string, unknown>[] = [];
  for (const id of await store.ids('unit_aliases')) {
    const doc = await store.get('unit_aliases', id);
    if (doc && doc.deleted !== true) existingAliases.push(doc);
  }
  const aliasKeys = new Set<string>();
  for (const doc of existingAliases) {
    const shape = doc as Record<string, unknown>;
    const id = typeof shape.id === 'string' ? shape.id : '';
    const alias = typeof shape.alias === 'string' ? shape.alias : '';
    if (id) aliasKeys.add(id);
    if (alias) aliasKeys.add(unitLookupKey(alias));
  }
  for (const alias of seed.aliases) {
    const id = unitIdFromLabel(alias.alias);
    if (!id || aliasKeys.has(id) || aliasKeys.has(unitLookupKey(alias.alias))) continue;
    await store.put('unit_aliases', id, {
      id,
      alias: alias.alias,
      unit_id: alias.unitId,
      revision: 1,
    });
    aliasKeys.add(id);
    aliasKeys.add(unitLookupKey(alias.alias));
    result.aliasesCreated += 1;
  }

  return result;
}

/** True when a persisted unit document is a registry unit (has any registry field). */
export const isRegistryUnit = (unit: UnitInfo): boolean =>
  unit.dimension !== undefined || unit.factor_to_base !== undefined || unit.active === false;

// Re-exported for the callers that map persisted units to the CT-A2 records.
export { registryRecordOf };
