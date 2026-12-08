import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../../testing/mysqlStorage';
import { MIGRATIONS, runMigrations } from './migrations';
import { runInTransaction } from './transactions';
import {
  purgeSyncJournal,
  purgeSyncJournalScopes,
  readSyncJournalPage,
  recordSyncChanges,
  syncJournalLastRevision,
} from './syncChanges';

/**
 * The relational sync journal on the REAL MySQL (GO L1 — the cursor guarantee):
 * commit-ordered revisions under the sync_state row lock, atomicity (a rolled-back
 * business write publishes nothing), strict resume pagination and the retention purge.
 * A unique collection id per file run isolates the suite without touching shared state.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const COLL = `t_${randomUUID().slice(0, 8)}`;
const now = () => new Date();

describe.skipIf(!mysqlStorageConfigured)('relational sync journal (real local MySQL — GO L1)', () => {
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

  it('assigns consecutive revisions under the row lock and keeps the cursor position honest', async () => {
    expect(await syncJournalLastRevision(db, COLL)).toBe(0);
    const first = await db.transaction(async (trx) =>
      recordSyncChanges(trx, COLL, [{ id: 'a' }, { id: 'b', deleted: true }], now())
    );
    expect(first).toEqual({ from: 1, to: 2 });
    // An empty write re-reads the current position without moving it.
    const touched = await db.transaction(async (trx) => recordSyncChanges(trx, COLL, [{ id: 'c' }], now()));
    expect(touched).toEqual({ from: 3, to: 3 });
    expect(await syncJournalLastRevision(db, COLL)).toBe(3);
  });

  it('rolls back EVERYTHING (revisions and journal rows) with the failed business write', async () => {
    const before = await syncJournalLastRevision(db, COLL);
    await expect(
      db.transaction(async (trx) => {
        await recordSyncChanges(trx, COLL, [{ id: 'doomed' }], now());
        throw new Error('business rule failed');
      })
    ).rejects.toThrow('business rule failed');
    expect(await syncJournalLastRevision(db, COLL)).toBe(before);
    const rows = await db('sync_changes').where({ collection_id: COLL, doc_id: 'doomed' });
    expect(rows).toEqual([]);
  });

  it('serializes two concurrent writers on the row lock: gapless, disjoint, commit-ordered revisions', async () => {
    const releaseA = { open: () => {} };
    const gateA = new Promise<void>((resolve) => {
      releaseA.open = resolve;
    });
    // The journal position is read BEFORE any writer exists: no transaction can have
    // assigned (let alone committed) anything yet — the batch's expected span is exact.
    const before = await syncJournalLastRevision(db, COLL);
    const scopeA = runInTransaction(db);
    const scopeB = runInTransaction(db);
    const txnA = scopeA(async (trx) => {
      const recorded = await recordSyncChanges(trx, COLL, [{ id: 'A1' }, { id: 'A2' }], now());
      await gateA; // A holds the write lock through the rest of its transaction
      return recorded;
    });
    // Two concurrent second writers join whenever the lock clears: the assertion is
    // symmetric on purpose — whoever commits first owns the gapless range.
    const txnB = scopeB(async (trx) => recordSyncChanges(trx, COLL, [{ id: 'B1' }], now()));
    const txnC = scopeB(async (trx) => recordSyncChanges(trx, COLL, [{ id: 'C1' }], now()));
    await new Promise((resolve) => setTimeout(resolve, 150)); // the losers are waiting on the lock
    releaseA.open();
    const [a, b, c] = await Promise.all([txnA, txnB, txnC]);
    // WHO wins the first lock is not predictable (all three open their transaction at
    // once — the arbitration is a property of the database, not of the test): the
    // invariants asserted are therefore order-free — each call received exactly the
    // width of its own write, and the three ranges together tile 1..4 with no gap,
    // no overlap and no re-issue (commit-ordered by construction of the lock).
    const ranges = [a, b, c].sort((x, y) => x.from - y.from);
    expect(a.to - a.from + 1).toBe(2); // A's own write is two entries wide
    expect(b.to - b.from + 1).toBe(1);
    expect(c.to - c.from + 1).toBe(1);
    expect(ranges[0].from).toBe(before + 1); // the batch starts exactly at the journal position
    expect(ranges[1].from).toBe(ranges[0].to + 1); // no gap, no overlap
    expect(ranges[2].from).toBe(ranges[1].to + 1);
    expect(ranges[2].to).toBe(before + 4);
    expect(await syncJournalLastRevision(db, COLL)).toBe(before + 4);
  });

  it('pages the resume strictly after the composite cursor (revision, then doc_id)', async () => {
    const COLL2 = `p_${randomUUID().slice(0, 8)}`;
    await db.transaction(async (trx) => recordSyncChanges(trx, COLL2, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], now()));
    const page1 = await readSyncJournalPage(db, COLL2, { revision: 0 }, 2);
    expect(page1.rows.map((row) => row.doc_id)).toEqual(['a', 'b']);
    expect([page1.rows[1].revision, page1.rows[1].doc_id]).toEqual([2, 'b']);
    const page2 = await readSyncJournalPage(
      db,
      COLL2,
      { revision: page1.rows[1].revision, id: page1.rows[1].doc_id },
      10
    );
    expect(page2.rows.map((row) => row.doc_id)).toEqual(['c']);
    // Legacy numeric cursor: everything after the revision.
    const page3 = await readSyncJournalPage(db, COLL2, { revision: 1 }, 10);
    expect(page3.rows.map((row) => row.doc_id)).toEqual(['b', 'c']);
    // Up-to-date cursor: nothing.
    const page4 = await readSyncJournalPage(db, COLL2, { revision: 3 }, 10);
    expect(page4.rows).toEqual([]);
  });

  it('the retention purge removes only what is past the cutoff, never the reachable rows', async () => {
    const COLL3 = `r_${randomUUID().slice(0, 8)}`;
    await db.transaction(async (trx) => recordSyncChanges(trx, COLL3, [{ id: 'old', deleted: true }], now()));
    await db('sync_changes')
      .where({ collection_id: COLL3 })
      .update({ changed_at: new Date(Date.now() - 90 * 24 * 3600 * 1000) });
    await db.transaction(async (trx) => recordSyncChanges(trx, COLL3, [{ id: 'fresh' }], now()));
    const removed = await purgeSyncJournal(db, new Date(Date.now() - 60 * 24 * 3600 * 1000));
    expect(removed).toBeGreaterThanOrEqual(1);
    const rows = await readSyncJournalPage(db, COLL3, { revision: 0 }, 10);
    expect(rows.rows.map((row) => row.doc_id)).toEqual(['fresh']); // the tombstone is gone, the live row stays
  });

  it('the scope purge (test-fixture cleanup) removes ONLY the given scopes and never lowers the counter', async () => {
    const COLL4 = `r_${randomUUID().slice(0, 8)}`;
    const write = (entries: { id: string; scope?: string }[]) =>
      db.transaction((trx) => recordSyncChanges(trx, COLL4, entries, now()));
    await write([
      { id: 'a1', scope: 'u-fixture' },
      { id: 'b1', scope: 'u-other' },
      { id: 'a2', scope: 'u-fixture' },
    ]);
    await purgeSyncJournalScopes(db, COLL4, ['u-fixture']);
    // Only the foreign scope survives; a client resuming strictly AFTER (2, 'b1') gets nothing.
    const rows = await readSyncJournalPage(db, COLL4, { revision: 2, id: 'b1' }, 10, 'u-other');
    expect(rows.rows).toEqual([]);
    const page = await readSyncJournalPage(db, COLL4, { revision: 0 }, 10, 'u-other');
    expect(page.rows.map((row) => ({ doc_id: row.doc_id, revision: row.revision }))).toEqual([
      { doc_id: 'b1', revision: 2 },
    ]);
    // The counter NEVER goes backwards (a lowered counter would re-issue consumed revisions):
    // the next write continues after the removed tail's numbering.
    expect(await syncJournalLastRevision(db, COLL4)).toBe(3);
    await write([{ id: 'c1', scope: 'u-other' }]);
    expect(await syncJournalLastRevision(db, COLL4)).toBe(4);
    // An empty scope list is a no-op, and a cleanup of everything is still counter-safe.
    await purgeSyncJournalScopes(db, COLL4, []);
    await purgeSyncJournalScopes(db, COLL4, ['u-other']);
    expect(await syncJournalLastRevision(db, COLL4)).toBe(4);
    const empty = await readSyncJournalPage(db, COLL4, { revision: 0 }, 10);
    expect(empty.rows).toEqual([]);
  });
});
