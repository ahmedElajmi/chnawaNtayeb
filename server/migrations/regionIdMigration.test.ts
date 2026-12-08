import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import { migrateRegionIds } from './regionIdMigration';
import { sweepTranslations } from './translationSweep';
import { translationDocId } from '../../src/core/i18n/persistence';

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

const country = (id: string, regions: [string, string][]): Record<string, unknown> => ({
  id,
  dial: '+000',
  enabled: true,
  regions: regions.map(([rid, name]) => ({ id: rid, name_fr: name, name_ar: name })),
});

describe.skipIf(!mysqlStorageConfigured)('migrateRegionIds — global uniqueness of region ids (chef Option 2)', () => {
  it('qualifies every holder of a colliding id, remaps addresses, verifies uniqueness', async () => {
    const store = m1().fresh();
    await store.put('countries', 'BR', country('BR', [['ce', 'Ceará']]));
    await store.put('countries', 'CM', country('CM', [['ce', 'Centre']]));
    await store.put('countries', 'TN', country('TN', [['tunis', 'Tunis']]));
    await store.put('users', 'user_1', {
      id: 'user_1',
      address: { line: 'rue X', region: 'ce', city: 'Fortaleza', postalCode: '', country: 'BR' },
    });

    const report = await migrateRegionIds(store);
    expect(report.regionsRenamed).toBe(2);
    expect(report.countriesRewritten).toBe(2);
    expect(report.addressesRemapped).toBe(1);
    expect(report.remainingCollisions).toEqual([]);
    expect(report.unresolvable).toEqual([]);

    // The correspondence is persisted explicitly (one line per country + old id):
    const line = await store.get('migration_region_ids', 'BR_ce');
    expect(line).toMatchObject({ country: 'BR', old_id: 'ce', new_id: 'br_ce' });
    // The names are preserved; only the identity moved:
    const br = (await store.get('countries', 'BR')) as { regions: { id: string; name_fr: string; name_ar: string }[] };
    expect((br.regions as { id: string; name_fr: string }[])[0]).toEqual({
      id: 'br_ce',
      name_fr: 'Ceará',
      name_ar: 'Ceará',
    });
    const cm = (await store.get('countries', 'CM')) as { regions: { id: string; name_fr: string; name_ar: string }[] };
    expect((cm.regions as { id: string; name_fr: string }[])[0]).toEqual({
      id: 'cm_ce',
      name_fr: 'Centre',
      name_ar: 'Centre',
    });
    // The stored address follows its region:
    const user = (await store.get('users', 'user_1')) as { address: { region?: string } };
    expect(user.address?.region).toBe('br_ce');
  });

  it('is idempotent and resumable: a converged run writes nothing; a partial one converges', async () => {
    const store = m1().fresh();
    await store.put('countries', 'BR', country('BR', [['ce', 'Ceará']]));
    await store.put('countries', 'CM', country('CM', [['ce', 'Centre']]));

    const first = await migrateRegionIds(store);
    expect(first.regionsRenamed).toBe(2);
    const second = await migrateRegionIds(store);
    expect(second.regionsRenamed).toBe(0);
    expect(second.countriesRewritten).toBe(0);
    expect(second.planEntriesPersisted).toBe(0);
    expect(second.remainingCollisions).toEqual([]);

    // Resumption: a PARTIAL state (the plan was PERSISTED before the interruption, one
    // country already migrated) converges through the persisted correspondence — nothing
    // applied twice, nothing lost.
    const partial = m1().fresh();
    await partial.put('countries', 'BR', country('BR', [['br_ce', 'Ceará']])); // already migrated
    await partial.put('countries', 'CM', country('CM', [['ce', 'Centre']])); // not yet
    // The plan persisted before the interruption (explicit correspondence):
    await partial.put('migration_region_ids', 'CM_ce', { id: 'CM_ce', country: 'CM', old_id: 'ce', new_id: 'cm_ce' });
    const resumed = await migrateRegionIds(partial);
    expect(resumed.remainingCollisions).toEqual([]);
    const cm = (await partial.get('countries', 'CM')) as { regions: { id: string }[] };
    expect(cm.regions[0].id).toBe('cm_ce'); // the persisted plan is reused
  });

  it('never overwrites: an unresolvable qualified id is reported, the countries untouched', async () => {
    const store = m1().fresh();
    await store.put('countries', 'BR', country('BR', [['pe', 'Pernambuco']]));
    await store.put('countries', 'PE', country('PE', [['pe', 'Lima']]));
    await store.put('countries', 'XX', country('XX', [['br_pe', 'Some region']]));

    const report = await migrateRegionIds(store);
    expect(report.unresolvable).toContain('BR/pe: collision');
    // BR keeps its (colliding) id — the ambiguity waits for the chef, nothing is invented:
    const br = (await store.get('countries', 'BR')) as { regions: { id: string }[] };
    expect(br.regions[0].id).toBe('pe');
    // The resolvable side was migrated, so 'pe' now belongs to BR alone: no remaining
    // collision (the report lists the unresolvable line; the chef decides next).
    expect(report.remainingCollisions).toEqual([]);
  });
});

describe.skipIf(!mysqlStorageConfigured)('i18n sweep after the region migration (the collision is gone)', () => {
  it('writes every region translation without divergence once ids are globally unique', async () => {
    const store = m1().fresh();
    await store.put('countries', 'BR', country('BR', [['ce', 'Ceará']]));
    await store.put('countries', 'CM', country('CM', [['ce', 'Centre']]));

    await migrateRegionIds(store);
    const report = await sweepTranslations(store);
    // The region rows: every region's translations written, NO divergence, NO diff:
    expect(report.diffs.filter((d) => !d.includes('name/') || false)).toEqual([]);
    expect(report.divergences).toEqual([]);
    const cmRow = await store.get('region_translations', translationDocId('cm_ce', 'fr'));
    expect(cmRow).toMatchObject({ name: 'Centre' });
    const brRow = await store.get('region_translations', translationDocId('br_ce', 'fr'));
    expect(brRow).toMatchObject({ name: 'Ceará' });
  });
});
