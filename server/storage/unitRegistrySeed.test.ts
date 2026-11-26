/**
 * Migration M1 tests (lot F2-L2-a): the seeding of the central unit registry on a REAL
 * DataStore (memory adapter here; the SQL adapter runs the same core derivation through
 * the DataStore contract harness). Proves the M1 guarantees:
 * - the three collections are seeded from the derived core seed (nothing invented);
 * - an existing `units` document keeps its id AND its editorial content, only the missing
 *   registry fields are filled (arbitrage 3: ids and references preserved);
 * - re-runnable without damage: a second run is a no-op (same counts at zero).
 * M1 touches ONLY the registry collections — the ingredients (M2) and the stock (M3)
 * are other migrations' responsibility.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryDataStore } from './memoryDataStore';
import { seedUnitRegistry } from './unitRegistrySeed';
import type { DataStore } from './types';
import {
  deriveUnitRegistrySeed,
  parseStoredUnitAlias,
  parseStoredUnitDimension,
  parseStoredUnitInfo,
} from '../../src/core/units';

let store: DataStore;

beforeAll(async () => {
  store = createMemoryDataStore();
});

afterAll(async () => {
  // The memory store holds nothing durable; nothing to close.
});

const docsOf = async (name: string): Promise<Record<string, unknown>[]> => {
  const docs: Record<string, unknown>[] = [];
  for (const id of await store.ids(name)) {
    const doc = await store.get(name, id);
    if (doc) docs.push(doc);
  }
  return docs;
};

describe('seedUnitRegistry — migration M1', () => {
  it('seeds the dimensions, the units and the aliases from the derived core seed', async () => {
    const result = await seedUnitRegistry(store);
    const seed = deriveUnitRegistrySeed();
    expect(result.dimensionsCreated).toBe(2);
    expect(result.unitsCreated).toBe(seed.units.length);
    expect(result.aliasesCreated).toBe(seed.aliases.length);
    // Dimensions: readable by the domain parser
    const dimensions = (await docsOf('unit_dimensions')).map((d) => parseStoredUnitDimension(d));
    expect(dimensions.map((d) => d?.id).sort()).toEqual(['mass', 'volume']);
    expect(dimensions.every((d) => (d?.label_fr.length ?? 0) > 0)).toBe(true);
    // Units: every seed unit resolves through the persisted documents
    const units = (await docsOf('units')).map((d) => parseStoredUnitInfo(d));
    for (const entry of seed.units) {
      const unit = units.find((u) => u?.id === entry.record.id);
      expect(unit, `unit ${entry.record.id}`).toBeTruthy();
      expect(unit?.label).toBe(entry.label);
      expect(unit?.dimension).toEqual(entry.record.dimension);
      expect(unit?.factor_to_base).toEqual(entry.record.factorToBase);
    }
    // Aliases: every seed alias resolves and points at an existing unit
    const aliases = (await docsOf('unit_aliases')).map((d) => parseStoredUnitAlias(d));
    for (const alias of seed.aliases) {
      const doc = aliases.find((a) => a?.alias === alias.alias);
      expect(doc, `alias ${alias.alias}`).toBeTruthy();
      expect(doc?.unit_id).toBe(alias.unitId);
    }
  });

  it('enriches an existing unit document WITHOUT touching its id or its editorial content', async () => {
    // A legacy editorial document (super admin description, no registry fields) replaces
    // the seeded kg: the M1 run matches it BY ID and only FILLS the missing fields.
    await store.put('units', 'kg', {
      id: 'kg',
      label: 'kg',
      kind: 'mass',
      description_fr: 'Kilogramme',
      description_derja: '',
      description_ar: '',
      revision: 7,
    });
    const before = await docsOf('units');
    const result = await seedUnitRegistry(store);
    expect(result.unitsCreated).toBe(0);
    expect(result.unitsEnriched).toBe(1); // only the registry fields were missing
    const after = await docsOf('units');
    expect(after.length).toBe(before.length); // ids preserved, no duplicate
    const kg = after.find((d) => d.id === 'kg');
    expect(kg?.label).toBe('kg');
    expect(kg?.description_fr).toBe('Kilogramme'); // editorial content untouched
    expect(kg?.dimension).toBe('mass'); // registry fields filled from the seed
    expect(kg?.factor_to_base).toBe(1000);
  });

  it('is re-runnable without damage: the second run is a no-op', async () => {
    const beforeUnits = await docsOf('units');
    const beforeAliases = await docsOf('unit_aliases');
    const result = await seedUnitRegistry(store);
    expect(result).toEqual({ dimensionsCreated: 0, unitsCreated: 0, unitsEnriched: 0, aliasesCreated: 0 });
    expect(await docsOf('units')).toEqual(beforeUnits);
    expect(await docsOf('unit_aliases')).toEqual(beforeAliases);
  });

  it('touches only the registry collections (M2 and M3 are other migrations)', async () => {
    for (const name of ['ingredients', 'recipes']) {
      expect(await store.ids(name)).toEqual([]);
    }
  });
});
