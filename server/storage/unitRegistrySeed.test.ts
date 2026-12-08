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

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import { seedUnitRegistry } from './unitRegistrySeed';
import { migrateUnits } from '../migrations/unitRegistryMigration';
import type { DataStore } from './types';
import { deriveUnitRegistrySeed, parseStoredUnitDimension, parseStoredUnitInfo } from '../../src/core/units';

let store: DataStore;
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
  store = m1().fresh();
});

afterAll(async () => {
  await mysqlWorld?.close();
  mysqlWorld = null;
});

const docsOf = async (name: string): Promise<Record<string, unknown>[]> => {
  const docs: Record<string, unknown>[] = [];
  for (const id of await store.ids(name)) {
    const doc = await store.get(name, id);
    if (doc) docs.push(doc);
  }
  return docs;
};

describe.skipIf(!mysqlStorageConfigured)('seedUnitRegistry — migration M1', () => {
  it('seeds the dimensions and the units from the derived core seed (no alias — chef framework 26/11)', async () => {
    const result = await seedUnitRegistry(store);
    const seed = deriveUnitRegistrySeed();
    expect(result.dimensionsCreated).toBe(2);
    expect(result.unitsCreated).toBe(seed.units.length);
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
    // No alias document is written (chef framework 26/11 — no alias mechanism):
    expect(await docsOf('unit_aliases')).toEqual([]);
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
    const result = await seedUnitRegistry(store);
    expect(result).toEqual({ dimensionsCreated: 0, unitsCreated: 0, unitsEnriched: 0 });
    expect(await docsOf('units')).toEqual(beforeUnits);
  });

  it('touches only the registry collections (M2 and M3 are other migrations)', async () => {
    for (const name of ['ingredients', 'recipes']) {
      expect(await store.ids(name)).toEqual([]);
    }
  });
});

describe.skipIf(!mysqlStorageConfigured)('seedUnitRegistry — M4 gate (audit D 28/11)', () => {
  // A migrated space (M4 ran after M1) must stay untouched by EVERY restart: no legacy
  // resurrection, no deleted-marker loss, no dimension re-creation (chef GO 28/11).
  it('never resurrects the retired legacy documents after M4, run after run', async () => {
    const gated = m1().fresh();
    await seedUnitRegistry(gated);
    await migrateUnits(gated);
    const liveIdsOf = async (name: string): Promise<string[]> => {
      const out: string[] = [];
      for (const id of await gated.ids(name)) {
        const doc = (await gated.get(name, id)) as Record<string, unknown> | null;
        if (doc && doc.deleted !== true) out.push(String(doc.id ?? id));
      }
      return out.sort();
    };
    const unitsAfterM4 = await liveIdsOf('units');
    expect(unitsAfterM4.length).toBeGreaterThan(0);
    // Every live unit is target-form (UNT_) — EXCEPT the documented unresolvable custom
    // unit « jaune » (D5 N4, added to the derived seed by f36297a, kept verbatim without
    // a correspondence line: its target identity waits for the chef — M4 never invents one).
    const unresolvableLive = unitsAfterM4.filter((id) => !id.startsWith('UNT_'));
    expect(unresolvableLive, 'only « jaune » may stay live under its legacy id').toEqual(['jaune']);

    // Three simulated server restarts: each one runs M1 again (createDataStore does).
    for (let restart = 0; restart < 3; restart++) {
      const result = await seedUnitRegistry(gated);
      expect(result).toEqual({ dimensionsCreated: 0, unitsCreated: 0, unitsEnriched: 0 });
      expect(await liveIdsOf('units')).toEqual(unitsAfterM4);
    }
    // Every RETIRED legacy document keeps its deletion marker (never overwritten):
    for (const id of await gated.ids('units')) {
      if (id.startsWith('UNT_') || unresolvableLive.includes(id)) continue;
      const doc = (await gated.get('units', id)) as Record<string, unknown> | null;
      expect(doc?.deleted, id).toBe(true);
    }
  });

  // A NOT-yet-migrated space keeps the seeding behavior unchanged (the gate is M4-only).
  it('still seeds a legacy space where M4 has not run', async () => {
    const fresh = m1().fresh();
    const result = await seedUnitRegistry(fresh);
    expect(result.unitsCreated).toBe(deriveUnitRegistrySeed().units.length);
    expect(result.dimensionsCreated).toBe(2);
  });
});
