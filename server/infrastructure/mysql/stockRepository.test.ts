import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { createMysqlStockRepository } from './stockRepository';
import { MIGRATIONS, runMigrations } from './migrations';
import { purgeSyncJournalScopes } from './syncChanges';
import type { Knex } from 'knex';

/**
 * Repository integration tests of the stock socle on the REAL local MySQL (Étape B,
 * criterion 1 of § 13): final-state PUT, no-op semantics (T-5), idempotent DELETE (T-4),
 * referential enforcement through the real FKs (option A), user isolation (SOC-9) and
 * concurrent final states. SKIPPED when the environment does not configure
 * MYSQL_USER/MYSQL_DATABASE (the suite never invents a server) — run with the local
 * credentials in .env, never committed.
 *
 * FIXTURES: this suite creates its OWN test rows (fixed unique ids below) in the
 * referentials and the stock, and deletes them in afterAll. They are test fixtures, not
 * business data: no seed, no import of the real catalog ever happens here.
 */

const configured = Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);

const USER_A = 'u-stock-test-alice';
const USER_B = 'u-stock-test-bob';
const INGREDIENT = 'ing_stock_test_fixture';
const UNIT = 'UNT_STOCKTEST00000000001'; // 23 chars, VARCHAR(24)

describe.skipIf(!configured)('MySQL stock repository (real local server)', () => {
  let db: Knex;

  beforeAll(async () => {
    db = createMysqlConnection(readMysqlConfig());
    await runMigrations(db, MIGRATIONS);
    // Test-only referential fixtures (the FK targets); cleaned up below. Since migration
    // 003_user enriched the `users` referential (GO U1, domaine User), a user row is a full
    // User: the fixture satisfies every NOT NULL column with test-only values.
    const userFixture = (userId: string, username: string, email: string) => ({
      user_id: userId,
      username,
      email,
      first_name: 'Stock',
      last_name: 'Fixture',
      display_name: 'Stock Fixture',
      phone: null,
      preferred_language: 'fr',
      status: 'active',
      deletion_requested_at: null,
    });
    await db('users')
      .insert(userFixture(USER_A, 'u-stock-test-alice', 'u-stock-test-alice@example.test'))
      .onConflict('user_id')
      .ignore();
    await db('users')
      .insert(userFixture(USER_B, 'u-stock-test-bob', 'u-stock-test-bob@example.test'))
      .onConflict('user_id')
      .ignore();
    await db('ingredients').insert({ ingredient_id: INGREDIENT }).onConflict('ingredient_id').ignore();
    await db('units').insert({ unit_id: UNIT }).onConflict('unit_id').ignore();
  });

  afterAll(async () => {
    if (!db) return;
    // Cleanup in FK order: the stock rows first, then the fixture referentials.
    await db('stock_entries').whereIn('user_id', [USER_A, USER_B]).delete();
    // The journal rows of the fixture writes are residue of this suite exactly like the
    // rows above (append-only stream cleaned through the explicit scope purge helper).
    await purgeSyncJournalScopes(db, 'stock', [USER_A, USER_B]);
    await db('users').whereIn('user_id', [USER_A, USER_B]).delete();
    await db('ingredients').where('ingredient_id', INGREDIENT).delete();
    await db('units').where('unit_id', UNIT).delete();
    await db.destroy();
  });

  const repo = () => createMysqlStockRepository(db);

  it('PUT creates the declared-presence row with UTC server timestamps', async () => {
    const entry = await repo().put(USER_A, INGREDIENT, {});
    expect(entry).toEqual({
      ingredient_id: INGREDIENT,
      quantity: null,
      unit_id: null,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect(entry.created_at).toBe(entry.updated_at);
    expect(new Date(entry.created_at).toISOString()).toBe(entry.created_at); // ISO, Z
    const reread = await repo().get(USER_A, INGREDIENT);
    expect(reread).toEqual(entry);
  });

  it('PUT with a quantity replaces the state and keeps created_at', async () => {
    const before = await repo().put(USER_A, INGREDIENT, {});
    await new Promise((resolve) => setTimeout(resolve, 5)); // DATETIME(3) precision: a distinct instant
    const after = await repo().put(USER_A, INGREDIENT, { quantity: 3, unit_id: UNIT });
    expect(after.quantity).toBe(3);
    expect(after.unit_id).toBe(UNIT);
    expect(after.created_at).toBe(before.created_at); // never rewritten (§ 9)
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(new Date(before.updated_at).getTime());
  });

  it('a repeated identical PUT is a no-op: updated_at preserved (T-5)', async () => {
    const before = await repo().get(USER_A, INGREDIENT);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await repo().put(USER_A, INGREDIENT, { quantity: 3, unit_id: UNIT });
    expect(again.updated_at).toBe(before?.updated_at);
    expect(again.created_at).toBe(before?.created_at);
  });

  it('the no-op comparison runs at the stored DECIMAL precision', async () => {
    await repo().put(USER_A, INGREDIENT, { quantity: 0.12345, unit_id: UNIT });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await repo().put(USER_A, INGREDIENT, { quantity: 0.12345, unit_id: UNIT });
    const stored = await repo().get(USER_A, INGREDIENT);
    expect(stored?.quantity).toBeCloseTo(0.1235, 4); // DECIMAL(14,4)
    expect(again.updated_at).toBe(stored?.updated_at); // still a no-op
  });

  it('declared presence ⇄ known quantity round-trip (SOC-6/SOC-8)', async () => {
    const presence = await repo().put(USER_A, INGREDIENT, { quantity: null, unit_id: null });
    expect(presence.quantity).toBeNull();
    expect(presence.unit_id).toBeNull();
    const known = await repo().put(USER_A, INGREDIENT, { quantity: 2, unit_id: UNIT });
    expect(known.quantity).toBe(2);
  });

  it('unknown ingredient and unknown unit are refused through the real FKs', async () => {
    await expect(repo().put(USER_A, 'ing_stock_test_inconnu', {})).rejects.toMatchObject({
      code: 'unknown-ingredient',
    });
    await expect(
      repo().put(USER_A, INGREDIENT, { quantity: 1, unit_id: 'UNT_99999999999999999999' })
    ).rejects.toMatchObject({
      code: 'unknown-unit',
    });
  });

  it('isolation (SOC-9): users A and B never share a row', async () => {
    await repo().put(USER_B, INGREDIENT, { quantity: 7, unit_id: UNIT });
    const ofA = await repo().list(USER_A);
    expect(ofA).toHaveLength(1);
    expect(ofA[0].quantity).toBe(2); // A's state, untouched by B's write
    const ofB = await repo().list(USER_B);
    expect(ofB).toHaveLength(1);
    expect(ofB[0].quantity).toBe(7);
    // The PK forbids a duplicate: the table cannot hold two rows for the same couple.
    const count = await db('stock_entries').where({ ingredient_id: INGREDIENT }).count('* as n');
    expect(Number((count[0] as { n: number }).n)).toBe(2); // exactly one row per user
  });

  it('concurrent PUTs converge to ONE row with one of the proposed final states', async () => {
    const quantities = [1, 2, 3, 4, 5, 6, 7, 8];
    await Promise.all(quantities.map((quantity) => repo().put(USER_A, INGREDIENT, { quantity, unit_id: UNIT })));
    const state = await repo().get(USER_A, INGREDIENT);
    expect(state?.quantity).toBeGreaterThanOrEqual(1);
    expect(state?.quantity).toBeLessThanOrEqual(8);
    const count = await db('stock_entries').where({ user_id: USER_A, ingredient_id: INGREDIENT }).count('* as n');
    expect(Number((count[0] as { n: number }).n)).toBe(1);
  });

  it('DELETE removes the row and is idempotent on an absent row (T-4)', async () => {
    await repo().delete(USER_A, INGREDIENT);
    expect(await repo().get(USER_A, INGREDIENT)).toBeNull();
    await expect(repo().delete(USER_A, INGREDIENT)).resolves.toBeUndefined(); // still fine
  });

  it('a PUT after a DELETE creates a FRESH row (state, not history)', async () => {
    await repo().put(USER_A, INGREDIENT, {});
    const first = await repo().get(USER_A, INGREDIENT);
    await repo().delete(USER_A, INGREDIENT);
    const second = await repo().put(USER_A, INGREDIENT, {});
    expect(new Date(second.created_at).getTime()).toBeGreaterThan(
      new Date(first?.created_at ?? second.created_at).getTime()
    );
    // Final state cleanup so the fixtures leave nothing behind
    await repo().delete(USER_A, INGREDIENT);
    await repo().delete(USER_B, INGREDIENT);
  });
});
