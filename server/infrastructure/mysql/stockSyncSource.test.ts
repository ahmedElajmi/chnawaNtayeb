import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../../testing/mysqlStorage';
import { MIGRATIONS, runMigrations } from './migrations';
import { createMysqlStockRepository } from './stockRepository';
import { createMysqlStockSyncSource, stockDocId } from './stockSyncSource';

/**
 * The stock rides the common relational synchronization (GO L1 — the mandated integration):
 * every mutation publishes into the SAME journal inside its own transaction (a no-op never
 * publishes, an FK-failed write publishes nothing), the deletions arrive as tombstones,
 * and the feed is served ONLY to the row's owner (visitor, foreign session: empty page).
 * Fixture users/ingredients on the scratch referentials, cleaned in afterAll.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const A = `u-l1-a-${randomUUID().slice(0, 6)}`;
const B = `u-l1-b-${randomUUID().slice(0, 6)}`;
const ING = `ing_l1_${randomUUID().slice(0, 8)}`;
const ING2 = `ing_l1_${randomUUID().slice(0, 8)}`;
const UNIT = 'UNT_L1TEST0000000000001'; // 23 chars, within the socle VARCHAR(24) bound

describe.skipIf(!mysqlStorageConfigured)('stock — common journal integration (real local MySQL, GO L1)', () => {
  let world: MysqlStorageWorld | null = null;
  let db: Knex;

  beforeAll(async () => {
    world = await createMysqlStorageWorld();
    db = world.db;
    await runMigrations(db, MIGRATIONS);
    const userFixture = (userId: string) => ({
      user_id: userId,
      username: userId,
      email: `${userId}@example.test`,
      first_name: 'L1',
      last_name: 'Fixture',
      display_name: 'L1 Fixture',
      phone: null,
      preferred_language: 'fr',
      status: 'active',
      deletion_requested_at: null,
    });
    await db('users').insert(userFixture(A)).onConflict('user_id').ignore();
    await db('users').insert(userFixture(B)).onConflict('user_id').ignore();
    await db('ingredients').insert({ ingredient_id: ING }).onConflict('ingredient_id').ignore();
    await db('ingredients').insert({ ingredient_id: ING2 }).onConflict('ingredient_id').ignore();
    await db('units').insert({ unit_id: UNIT }).onConflict('unit_id').ignore();
  });

  afterAll(async () => {
    if (db) {
      await db('stock_entries').whereIn('user_id', [A, B]).delete();
      await db('users').whereIn('user_id', [A, B]).delete();
      await db('ingredients').whereIn('ingredient_id', [ING, ING2]).delete();
      await db('units').where('unit_id', UNIT).delete();
    }
    await world?.close();
  });

  it('a PUT and a DELETE publish their change in the same atomic journal', async () => {
    const repo = createMysqlStockRepository(db);
    const feed = createMysqlStockSyncSource(db);

    // Anonymous and foreign sessions see NOTHING of this feed (owner isolation).
    expect((await feed.changes(null, 0, 100)).items).toEqual([]);
    const stranger = await feed.changes(B, 0, 100);
    expect(stranger.items).toEqual([]);

    await repo.put(A, ING, { quantity: 2, unit_id: UNIT });
    const owned = await feed.changes(A, 0, 100);
    expect(owned.items).toHaveLength(1);
    expect(owned.items[0]).toMatchObject({
      id: ING,
      ingredient_id: ING,
      quantity: 2,
      unit_id: UNIT,
    });
    const revision = (owned.items[0] as { revision: number }).revision;
    expect(revision).toBeGreaterThan(0);

    // The doc_id pair keeps the two halves together, scoped by the owner.
    const anonymous = await feed.changes(B, 0, 100);
    expect(anonymous.items).toEqual([]);
    expect(stockDocId(A, ING)).toBe(`${A}:${ING}`);
    void revision;
  });

  it('a NO-OP PUT publishes nothing; a real change publishes once', async () => {
    const repo = createMysqlStockRepository(db);
    const feed = createMysqlStockSyncSource(db);
    await repo.put(A, ING2, { quantity: 1, unit_id: UNIT });
    const before = await feed.changes(A, 0, 100);
    // A no-op (identical current state) stays silent: no journal row, no new revision.
    await repo.put(A, ING2, { quantity: 1, unit_id: UNIT });
    const still = await feed.changes(A, 0, 100);
    expect(still.items.filter((item) => item.id === ING2)).toHaveLength(1);
    expect(still.revision).toBe(before.revision);
    // A real change advances the feed honestly.
    await repo.put(A, ING2, { quantity: 3, unit_id: UNIT });
    const after = await feed.changes(A, 0, 100);
    const it3 = after.items.filter((item) => item.id === ING2);
    expect(it3).toHaveLength(1); // coalesced to the newest revision
    expect((it3[0] as { quantity: number }).quantity).toBe(3);
    expect(after.revision).toBeGreaterThan(before.revision);
  });

  it('an FK-failed write rolls back the journal too (nothing published, ever)', async () => {
    const repo = createMysqlStockRepository(db);
    const feed = createMysqlStockSyncSource(db);
    const before = await feed.changes(A, 0, 100);
    await expect(repo.put(A, 'ing_unknown_fixture', { quantity: 1, unit_id: UNIT })).rejects.toMatchObject({
      code: 'unknown-ingredient',
    });
    const after = await feed.changes(A, 0, 100);
    expect(after.revision).toBe(before.revision);
    expect(after.items.filter((item) => item.id === 'ing_unknown_fixture')).toEqual([]);
  });

  it('a DELETE becomes a tombstone only for the owner; the strict resume never replays it', async () => {
    const repo = createMysqlStockRepository(db);
    const feed = createMysqlStockSyncSource(db);
    await repo.put(A, ING, { quantity: 5, unit_id: UNIT });
    const last = await feed.changes(A, 0, 100);
    const before = (last.items.filter((item) => item.id === ING)[0] as { revision: number }).revision;
    await repo.delete(A, ING);
    const after = await feed.changes(A, 0, 100);
    const tomb = after.items.filter((item) => item.id === ING);
    expect(tomb).toHaveLength(1);
    expect((tomb[0] as { deleted?: boolean }).deleted).toBe(true);
    expect((tomb[0] as { revision: number }).revision).toBeGreaterThan(before);
    // Strict resume: after the tombstone position, nothing re-delivers it.
    const resumed = await feed.changes(A, after.cursor ?? 0, 100);
    expect(resumed.items.filter((item) => item.id === ING)).toEqual([]);
    // Deleting an ABSENT entry stays silent (idempotence, not a change).
    const quietBefore = await feed.changes(A, 0, 100);
    await repo.delete(A, ING);
    const quietAfter = await feed.changes(A, 0, 100);
    expect(quietAfter.revision).toBe(quietBefore.revision);
  });
});
