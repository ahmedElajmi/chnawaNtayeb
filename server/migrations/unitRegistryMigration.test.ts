import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import { migrateUnits } from './unitRegistryMigration';
import { parseStoredTargetUnit, parseStoredTargetDimension } from '../../src/core/units';
import { seedUnitRegistry } from '../storage/unitRegistrySeed';

/** GO M1: the DataStore backing is the REAL MySQL engine — one disposable scratch
 * database for the file; every scenario claims a fresh store (queued deterministic reset). */
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
});

afterAll(async () => {
  await mysqlWorld?.close();
  mysqlWorld = null;
});

const legacyUnit = (id: string, label: string, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  label,
  kind: patch.dimension ?? 'count',
  description_fr: '',
  description_derja: '',
  description_ar: '',
  ...patch,
});

describe.skipIf(!mysqlStorageConfigured)('migrateUnits — M4 toward the target registry (chef order 26/11)', () => {
  // A fully seeded space (M1 first): an undefined correspondence creation NEVER erases the
  // base-unit link established by a converted legacy document (regression of the audit C2).
  it('keeps every base-unit link when M1 seeded the whole registry first', async () => {
    // The REAL pre-migration state: M1 seeded the whole registry from the code (the 35
    // correspondence units incl. the base units g / ml, PLUS the D5 N4 written-form unit
    // « jaune » — counted, without factor, added to the derived seed by f36297a and
    // deliberately left WITHOUT a correspondence line: its target identity waits for the
    // chef). Every correspondence line is consumed by a match, `unusedCorrespondence` is
    // empty. The regression this locks: the correspondence-creation branch used to
    // overwrite the base links with `undefined`.
    const store = m1().fresh();
    await seedUnitRegistry(store);
    const report = await migrateUnits(store);
    expect(report.legacyUnitsRead).toBe(36); // 35 correspondence units + « jaune » (D5 N4)
    expect(report.unitsConverted).toBe(35); // « jaune » is never invented a target identity
    // « jaune » stays verbatim, unresolvable (no correspondence line — D5 N4, chef 27/11):
    expect(report.unresolvable).toEqual([{ unit_id: 'jaune', label: 'jaune', reason: 'no-correspondence-line' }]);
    expect(report.legacyDimensionsRemoved).toBe(2); // the M1-era mass/volume docs retire too (m6)
    expect(report.divergences).toEqual([]); // « jaune » is not a divergence (never requalified)
    // The integrity gate MUST hold: every dimension link resolvable (C2 fix).
    expect(report.integrityProblems).toEqual([]);
    // The TARGET dimensions are read through the durable correspondence; the legacy
    // M1-era dimension documents were retired by m6 (tombstones, verbatim rollback):
    for (const legacyId of ['mass', 'volume'] as const) {
      const tomb = (await store.get('unit_dimensions', legacyId)) as Record<string, unknown> | null;
      expect(tomb?.deleted, legacyId).toBe(true);
      expect(tomb?.label_fr, legacyId).toBe(legacyId === 'mass' ? 'Masse' : 'Volume'); // kept verbatim
    }
    for (const code of ['MASS', 'VOLUME'] as const) {
      const line = (await store.get('migration_unit_ids', `DIM_${code}`)) as Record<string, unknown>;
      const dim = parseStoredTargetDimension(await store.get('unit_dimensions', String(line.new_id)));
      expect(dim?.code, code).toBe(code);
      expect(dim?.base_unit_id, code).toBeTruthy();
      const base = parseStoredTargetUnit(await store.get('units', dim?.base_unit_id as string));
      expect(base?.base_factor, code).toBe(1);
      expect(['GRAM', 'MILLILITER']).toContain(base?.code);
    }
  });

  it('an empty space gets the target registry from the validated correspondence', async () => {
    const store = m1().fresh();
    const report = await migrateUnits(store);
    expect(report.legacyUnitsRead).toBe(0);
    expect(report.unitsConverted).toBe(35);
    expect(report.dimensionsConverted).toBe(2);
    expect(report.unresolvable).toEqual([]);
    expect(report.integrityProblems).toEqual([]);
    // Two passes: every dimension carries a resolvable base unit with factor 1.
    for (const id of await store.ids('unit_dimensions')) {
      const dim = (await store.get('unit_dimensions', id)) as Record<string, unknown>;
      expect(dim.code === 'MASS' || dim.code === 'VOLUME').toBe(true);
      const base = (await store.get('units', String(dim.base_unit_id))) as Record<string, unknown> | null;
      expect(base?.code === 'GRAM' || base?.code === 'MILLILITER').toBe(true);
      expect(base?.base_factor).toBe(1);
    }
    // The ids follow the entity conventions (prefix + 20 digits), never regenerated:
    for (const id of await store.ids('units')) expect(id).toMatch(/^UNT_[0-9]{20}$/);
    for (const id of await store.ids('unit_dimensions')) expect(id).toMatch(/^DIM_[0-9]{20}$/);
  });

  it('legacy documents are converted with the correspondence, then removed after verification', async () => {
    const store = m1().fresh();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'mass', factor_to_base: 1000 }));
    await store.put('units', 'custom', legacyUnit('custom', 'barquette maison', { kind: 'count' }));
    const report = await migrateUnits(store);
    expect(report.legacyUnitsRead).toBe(2);
    expect(report.unitsConverted).toBe(35); // 34 created from the correspondence + kg converted
    expect(report.legacyDocsRemoved).toBe(1); // only the CONVERTED legacy doc is removed
    expect(report.unresolvable).toEqual([
      { unit_id: 'custom', label: 'barquette maison', reason: 'no-correspondence-line' },
    ]);
    // The custom unit is kept verbatim (never reinterpreted):
    const kept = (await store.get('units', 'custom')) as Record<string, unknown>;
    expect(kept.label).toBe('barquette maison');
    // The converted kg: a UNT id, the code KILOGRAM, the legacy slug mapped durably:
    const line = (await store.get('migration_unit_ids', 'kg')) as Record<string, unknown>;
    expect(String(line.new_id)).toMatch(/^UNT_[0-9]{20}$/);
    const converted = parseStoredTargetUnit(await store.get('units', String(line.new_id)));
    expect(converted).toMatchObject({ code: 'KILOGRAM', symbol: 'kg', base_factor: 1000 });
    // No legacy slug doc remains visible:
    const kgLegacy = await store.get('units', 'kg');
    expect((kgLegacy as Record<string, unknown> | null)?.deleted).toBe(true);
  });

  it('the names and descriptions travel to the global i18n engine, without loss', async () => {
    const store = m1().fresh();
    await store.put(
      'units',
      'c-a-s',
      legacyUnit('c-a-s', 'c.à.s', {
        description_fr: 'Cuillère à soupe (environ 15 ml)',
        description_derja: 'Ma3l9a kbira',
      })
    );
    const report = await migrateUnits(store);
    const newId = String(((await store.get('migration_unit_ids', 'c-a-s')) as Record<string, unknown>).new_id);
    // 2 rows for the legacy unit (fr row carries name + description merged) + 1 row per
    // correspondence-created unit (34, the validated French names) = 36 rows written:
    expect(report.translationRowsWritten).toBe(36);
    const fr = (await store.get('unit_translations', `TRA_${newId}-fr`)) as Record<string, unknown>;
    expect(fr.name).toBe('c.à.s');
    expect(fr.description).toBe('Cuillère à soupe (environ 15 ml)');
    const derja = (await store.get('unit_translations', `TRA_${newId}-derja`)) as Record<string, unknown>;
    expect(derja.description).toBe('Ma3l9a kbira');
    // Nothing is invented for the languages without text:
    expect(await store.get('unit_translations', `TRA_${newId}-ar`)).toBeNull();
  });

  it('is idempotent: the second run generates nothing new (ids, docs, translations)', async () => {
    const store = m1().fresh();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'mass', factor_to_base: 1000 }));
    const first = await migrateUnits(store);
    const beforeUnits = await store.ids('units');
    const beforeDims = await store.ids('unit_dimensions');
    const beforeArtifact = await store.ids('migration_unit_ids');
    const beforeRows = await store.ids('unit_translations');
    const second = await migrateUnits(store);
    expect(second.unitsConverted).toBe(0);
    expect(second.dimensionsConverted).toBe(0);
    expect(second.correspondenceLinesPersisted).toBe(0);
    expect(second.translationRowsWritten).toBe(0);
    expect(second.integrityProblems).toEqual([]);
    expect(await store.ids('units')).toEqual(beforeUnits);
    expect(await store.ids('unit_dimensions')).toEqual(beforeDims);
    expect(await store.ids('migration_unit_ids')).toEqual(beforeArtifact);
    expect(await store.ids('unit_translations')).toEqual(beforeRows);
    expect(first.integrityProblems).toEqual([]);
  });

  it('resumes after interruption through the persisted correspondence', async () => {
    const store = m1().fresh();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'mass', factor_to_base: 1000 }));
    await migrateUnits(store); // full run
    const line = (await store.get('migration_unit_ids', 'kg')) as Record<string, unknown>;
    const kgId = String(line.new_id);
    // Simulate a partial state: the correspondence artifact survives, the kg unit doc vanished.
    await store.put('units', kgId, { id: kgId, deleted: true });
    const resumed = await migrateUnits(store);
    // The artifact is REUSED — the regenerated document keeps the SAME id:
    expect(resumed.correspondenceLinesPersisted).toBe(0);
    const again = (await store.get('migration_unit_ids', 'kg')) as Record<string, unknown>;
    expect(String(again.new_id)).toBe(kgId);
    expect(resumed.integrityProblems).toEqual([]);
  });

  it('factor and dimension divergences are kept as persisted and reported (never requalified)', async () => {
    const store = m1().fresh();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'volume', factor_to_base: 999 }));
    const report = await migrateUnits(store);
    expect(report.divergences).toContain('kg: factor persisted 999 != validated 1000');
    expect(report.divergences).toContain('kg: dimension persisted volume != validated MASS');
    expect(report.integrityProblems).toEqual([]);
  });

  it('rewrites the ingredient purchase references through the correspondence', async () => {
    const store = m1().fresh();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'mass', factor_to_base: 1000 }));
    await store.put('ingredients', 'ing1', { id: 'ing1', default_purchase_unit_id: 'kg', revision: 1 });
    const report = await migrateUnits(store);
    expect(report.integrityProblems).toEqual([]);
    const ing = (await store.get('ingredients', 'ing1')) as Record<string, unknown>;
    expect(ing.default_purchase_unit_id).toMatch(/^UNT_[0-9]{20}$/);
  });
});
