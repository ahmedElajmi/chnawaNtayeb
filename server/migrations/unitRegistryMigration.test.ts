import { describe, expect, it } from 'vitest';
import { createMemoryDataStore } from '../storage/memoryDataStore';
import { migrateUnits } from './unitRegistryMigration';
import { parseStoredTargetUnit } from '../../src/core/units';

const legacyUnit = (id: string, label: string, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  label,
  kind: patch.dimension ?? 'count',
  description_fr: '',
  description_derja: '',
  description_ar: '',
  ...patch,
});

describe('migrateUnits — M4 toward the target registry (chef order 26/11)', () => {
  it('an empty space gets the target registry from the validated correspondence', async () => {
    const store = createMemoryDataStore();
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
    const store = createMemoryDataStore();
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
    const store = createMemoryDataStore();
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
    const store = createMemoryDataStore();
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
    const store = createMemoryDataStore();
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
    const store = createMemoryDataStore();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'volume', factor_to_base: 999 }));
    const report = await migrateUnits(store);
    expect(report.divergences).toContain('kg: factor persisted 999 != validated 1000');
    expect(report.divergences).toContain('kg: dimension persisted volume != validated MASS');
    expect(report.integrityProblems).toEqual([]);
  });

  it('rewrites the ingredient purchase references through the correspondence', async () => {
    const store = createMemoryDataStore();
    await store.put('units', 'kg', legacyUnit('kg', 'kg', { dimension: 'mass', factor_to_base: 1000 }));
    await store.put('ingredients', 'ing1', { id: 'ing1', default_purchase_unit_id: 'kg', revision: 1 });
    const report = await migrateUnits(store);
    expect(report.integrityProblems).toEqual([]);
    const ing = (await store.get('ingredients', 'ing1')) as Record<string, unknown>;
    expect(ing.default_purchase_unit_id).toMatch(/^UNT_[0-9]{20}$/);
  });
});
