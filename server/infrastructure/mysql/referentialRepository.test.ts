import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../../testing/mysqlStorage';
import { MIGRATIONS, runMigrations } from './migrations';
import { createMysqlReferentialCollection, createMysqlReferentialCollections } from './referentialRepository';

/**
 * The migrated referential domain on the REAL MySQL (GO L1 — priority domain): atomic
 * write+journal transactions, the same document shape the collections registry parsed,
 * tree parents RESTRICT, regions owned by their country, tombstones on removal, and a
 * change feed that coalesces rapid writes to the newest revision. Unique ids per run
 * isolate the suite; nothing else on the scratch base.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const UID = `l1t_${randomUUID().slice(0, 8)}`;

describe.skipIf(!mysqlStorageConfigured)('relational referential domain (real local MySQL — GO L1)', () => {
  let world: MysqlStorageWorld | null = null;
  let db: Knex;

  beforeAll(async () => {
    world = await createMysqlStorageWorld();
    db = world.db;
    await runMigrations(db, MIGRATIONS);
  });

  afterAll(async () => {
    await world?.close();
  });

  it('round-trips a category document (columns stay the source, the core fields come back)', async () => {
    const id = `ing_cat_${UID}`;
    const repo = createMysqlReferentialCollection(db, 'ingredient_categories');
    const revision = await repo.put(id, {
      id,
      parent_id: null,
      name_fr: 'L1 Test',
      name_derja: 'اختبار',
      name_ar: 'اختبار',
      name_derja_ar: 'اختبار',
      order: 7,
      icon: '🥕',
      built_in: true,
    });
    expect(revision).toBeGreaterThan(0);
    const doc = (await repo.get(id)) as { id: string; [k: string]: unknown };
    expect(doc.id).toBe(id);
    expect(doc.name_fr).toBe('L1 Test');
    expect(doc.name_derja).toBe('اختبار');
    expect(doc.name_derja_ar).toBe('اختبار');
    expect(doc.order).toBe(7);
    expect(doc.icon).toBe('🥕');
    expect(doc.built_in).toBe(true);
    expect(doc.revision).toBe(revision);
    // An optional field ABSENT comes back absent — never invented as '' or false.
    await repo.put(`ing_plain_${UID}`, {
      id: `ing_plain_${UID}`,
      parent_id: null,
      name_fr: 'P',
      name_derja: '',
      name_ar: '',
      order: 0,
    });
    const plain = await repo.get(`ing_plain_${UID}`);
    expect(plain && 'name_derja_ar' in plain).toBe(false);
    expect(plain && 'icon' in plain).toBe(false);
    expect(plain && 'built_in' in plain).toBe(false);
  });

  it('refuses an unknown tree parent (the tree self-reference RESTRICTs) — a 400, never a 500', async () => {
    const repo = createMysqlReferentialCollection(db, 'ingredient_categories');
    await expect(
      repo.put(`orphan_${UID}`, {
        id: `orphan_${UID}`,
        parent_id: `ghost_${UID}`,
        name_fr: 'X',
        name_derja: '',
        name_ar: '',
        order: 0,
      })
    ).rejects.toMatchObject({ code: 'invalid_document' });
    // Nothing was written and nothing was published: the transaction was whole.
    expect(await repo.get(`orphan_${UID}`)).toBeNull();
  });

  it('refuses to delete a category with children (RESTRICT keeps a tree whole)', async () => {
    const repo = createMysqlReferentialCollection(db, 'recipe_categories');
    await repo.put(`par_${UID}`, {
      id: `par_${UID}`,
      parent_id: null,
      name_fr: 'P',
      name_derja: '',
      name_ar: '',
      order: 0,
    });
    await repo.put(`child_${UID}`, {
      id: `child_${UID}`,
      parent_id: `par_${UID}`,
      name_fr: 'C',
      name_derja: '',
      name_ar: '',
      order: 0,
    });
    await expect(repo.remove(`par_${UID}`)).rejects.toMatchObject({ code: 'invalid_document' });
    expect(await repo.get(`par_${UID}`)).not.toBeNull();
  });

  it('publishes a tombstone on removal and keeps the change feed exact (no hole, no duplicate)', async () => {
    const repo = createMysqlReferentialCollection(db, 'ingredient_categories');
    const rev = await repo.put(`gone_${UID}`, {
      id: `gone_${UID}`,
      parent_id: null,
      name_fr: 'G',
      name_derja: '',
      name_ar: '',
      order: 1,
    });
    const removal = await repo.remove(`gone_${UID}`);
    expect(removal).toBeGreaterThan(rev);
    expect(await repo.get(`gone_${UID}`)).toBeNull();
    const page = await repo.changes(0, 100);
    const live = page.items.filter((item) => item.id === `gone_${UID}`);
    expect(live).toHaveLength(1); // coalesced to ONE entry
    expect(live[0] && (live[0] as { deleted?: boolean }).deleted).toBe(true);
    expect(live[0] && (live[0] as { revision: number }).revision).toBe(removal);
  });

  it('coalesces rapid rewrites: the feed serves the CURRENT content with the newest revision', async () => {
    const repo = createMysqlReferentialCollection(db, 'ingredient_categories');
    const first = await repo.put(`fast_${UID}`, {
      id: `fast_${UID}`,
      parent_id: null,
      name_fr: 'v1',
      name_derja: '',
      name_ar: '',
      order: 0,
    });
    const second = await repo.put(`fast_${UID}`, {
      id: `fast_${UID}`,
      parent_id: null,
      name_fr: 'v2',
      name_derja: '',
      name_ar: '',
      order: 1,
    });
    const page = await repo.changes(0, 100);
    const entries = page.items.filter((item) => item.id === `fast_${UID}`);
    expect(entries).toHaveLength(1);
    expect(entries[0] && entries[0].name_fr).toBe('v2');
    expect(entries[0] && entries[0].revision).toBe(second);
    expect(second).toBeGreaterThan(first);
  });

  it('the change feed resumes after the composite cursor exactly', async () => {
    const repo = createMysqlReferentialCollection(db, 'recipe_categories');
    // A full read first: the cursor marks the END of what was already delivered.
    const before = await repo.changes(0, 1000);
    expect(before.cursor).toBeDefined();
    await repo.put(`c2_${UID}`, {
      id: `c2_${UID}`,
      parent_id: null,
      name_fr: 'B',
      name_derja: '',
      name_ar: '',
      order: 0,
    });
    const after = await repo.changes(before.cursor!, 1000);
    const ids = after.items.map((item) => item.id);
    expect(ids).toContain(`c2_${UID}`);
    // Everything the before-read already delivered is NOT re-delivered (strict resume).
    const previouslyDelivered = new Set(
      before.items.filter((item) => item.id !== `c2_${UID}` && !item.deleted).map((item) => item.id as string)
    );
    expect(after.items.filter((item) => !item.deleted && previouslyDelivered.has(String(item.id)))).toEqual([]);
  });

  it('couples the regions to their country and replaces them whole', async () => {
    const repo = createMysqlReferentialCollection(db, 'countries');
    const regions = [
      { id: `reg_a_${UID}`, name_fr: 'A', name_ar: 'A' },
      { id: `reg_b_${UID}`, name_fr: 'B', name_ar: 'B' },
    ];
    await repo.put('TN', { id: 'TN', dial: '+216', enabled: true, regions });
    const first = (await repo.get('TN')) as { regions: Array<{ id: string }>; [k: string]: unknown };
    expect(first.regions.map((r) => r.id).sort()).toEqual([`reg_a_${UID}`, `reg_b_${UID}`].sort());
    await repo.put('TN', { id: 'TN', dial: '+216', enabled: true, regions: [regions[0]] });
    const second = (await repo.get('TN')) as { regions: Array<{ id: string }> };
    expect(second.regions.map((r) => r.id)).toEqual([`reg_a_${UID}`]);
  });

  it('keeps the languages registry shape (the identity of a row is its code)', async () => {
    const repo = createMysqlReferentialCollection(db, 'languages');
    await repo.put(`lb_${UID}`, { id: `lb_${UID}`, code: `lb_${UID}`, direction: 'rtl', is_active: false, order: 3 });
    const doc = (await repo.get(`lb_${UID}`)) as Record<string, unknown>;
    expect(doc.code).toBe(`lb_${UID}`);
    expect(doc.direction).toBe('rtl');
    expect(doc.is_active).toBe(false);
    expect(doc.order).toBe(3);
  });

  it('exposes every live id for the replace endpoints (tombstoned ids are gone)', async () => {
    const repo = createMysqlReferentialCollection(db, 'languages');
    const one = `i1_${UID.slice(4)}`; // codes stay within VARCHAR(16)
    const two = `i2_${UID.slice(4)}`;
    await repo.put(one, { id: one, code: one, direction: 'ltr', is_active: true, order: 0 });
    await repo.put(two, { id: two, code: two, direction: 'ltr', is_active: true, order: 1 });
    await repo.remove(one);
    expect(await repo.ids()).toContain(two);
    expect(await repo.ids()).not.toContain(one);
  });

  it('the four migrated collections ride one registry (factory sanity)', () => {
    const farms = createMysqlReferentialCollections(db);
    for (const name of ['recipe_categories', 'ingredient_categories', 'countries', 'languages'] as const) {
      expect(typeof farms[name].put).toBe('function');
      expect(typeof farms[name].changes).toBe('function');
    }
  });
});
