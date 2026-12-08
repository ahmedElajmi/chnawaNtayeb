import type { Knex } from 'knex';

/**
 * The relational change journal (GO L1 — arbitrage A8): the single synchronization stream
 * of the migrated relational domains. This module is INFRASTRUCTURE: it owns the
 * `sync_state` / `sync_changes` tables and nothing else. Every business write that must
 * be synchronizable calls `recordSyncChanges` INSIDE its own transaction (same commit:
 * a rolled-back business write never publishes anything, a committed write always did).
 *
 * Cursor guarantee — the documented proof of the protocol (see migration 007):
 * revisions are assigned under `SELECT ... FOR UPDATE` on the collection's `sync_state`
 * row, so concurrent writers serialize on that lock and the sequence handed out is
 * ordered by commit time with no visible gap. A client that consumed revision N can
 * never miss a committed change numbered <= N, and can never advance past a change that
 * is not yet committed (an uncommitted increment is invisible and unreserved).
 *
 * The composite cursor resumes on (revision, doc_id): pagination is stable even when
 * several doc_ids share one revision.
 *
 * The journal is append-only: rows are removed ONLY by the retention purge
 * (`purgeSyncJournal`), never by the write paths — a tombstone stays readable until the
 * purge, and a client older than the retention window re-reads the whole collection
 * (the documented full refresh), never a silent loss.
 */

/** The insertion order of the entries inside one write: stable, deterministic. */
export interface JournalChange {
  /** Document id (business shape: `ing_x`, `TN`, `fr`, `<uid>:<ingredient>` for the stock…). */
  id: string;
  /** True = a deletion marker (tombstone). */
  deleted?: boolean;
  /** Owner scope of a user-scoped domain (the stock: the uid). Empty for shared domains. */
  scope?: string;
}

export interface RecordedChanges {
  /** First revision assigned by this call. */
  from: number;
  /** Last revision assigned by this call (an empty call re-reads the current position). */
  to: number;
}

const STATE = 'sync_state';
const CHANGES = 'sync_changes';

const toNumber = (value: unknown): number => Number(value ?? 0) || 0;

/**
 * Records the changes of one business write inside the CALLER's transaction.
 * Entries are assigned consecutive revisions after a FOR UPDATE read+advance of the
 * collection's `sync_state` row — never outside a transaction, never without the lock.
 * Returns the revision range assigned (a single write usually produces one revision).
 */
export async function recordSyncChanges(
  trx: Knex.Transaction,
  collection: string,
  entries: readonly JournalChange[],
  at: Date = new Date()
): Promise<RecordedChanges> {
  if (!collection || collection.length > 64) throw new Error('syncChanges: invalid collection id');
  if (entries.some((e) => !e.id || e.id.length > 160 || (e.scope ?? '').length > 64)) {
    throw new Error('syncChanges: invalid journal entry');
  }
  // The state row is locked FIRST (SELECT ... FOR UPDATE), the creation is only attempted
  // when it does not exist — never the reverse: an INSERT IGNORE on an existing row takes
  // a SHARED duplicate-check lock and the S→X upgrade of two concurrent writers is a
  // textbook deadlock (observed and fixed here). The rare first-write race (both see
  // no row) is settled by the PK conflict: the loser re-reads under FOR UPDATE.
  const locked = await trx(STATE).where({ collection_id: collection }).select('last_revision').forUpdate();
  let last: number;
  if (locked.length === 0) {
    try {
      await trx(STATE).insert({ collection_id: collection, last_revision: 0, updated_at: at });
    } catch (error) {
      const driver = error as { code?: string; errno?: number } | null | undefined;
      if (driver?.code !== 'ER_DUP_ENTRY' && driver?.errno !== 1062) throw error;
    }
    const created = await trx(STATE).where({ collection_id: collection }).select('last_revision').forUpdate();
    last = toNumber(created[0]?.last_revision);
  } else {
    last = toNumber(locked[0]?.last_revision);
  }
  const to = last + entries.length;
  if (entries.length === 0) return { from: last, to: last };
  await trx(STATE).where({ collection_id: collection }).update({ last_revision: to, updated_at: at });
  const rows = entries.map((entry, i) => ({
    collection_id: collection,
    revision: last + i + 1,
    doc_id: entry.id,
    scope: entry.scope ?? '',
    deleted: entry.deleted === true,
    changed_at: at,
  }));
  await trx(CHANGES).insert(rows);
  return { from: last + 1, to };
}

/** The newest committed revision of a collection (0 = nothing was ever written). */
export async function syncJournalLastRevision(db: Knex, collection: string): Promise<number> {
  const rows = await db(STATE).where({ collection_id: collection }).select('last_revision');
  return toNumber(rows[0]?.last_revision);
}

/** One raw journal row as the cursor pages over them. */
export interface JournalPageRow {
  revision: number;
  doc_id: string;
  deleted: boolean;
}

export interface JournalPage {
  rows: JournalPageRow[];
  /** Newest committed revision known at read time (the epoch/refresh heuristic lives above). */
  lastRevision: number;
}

/**
 * Reads the next page of the change journal after a cursor. Ordered strictly by
 * (revision, doc_id): the composite cursor resumes EXACTLY after the last delivered
 * change, even inside a tie. Legacy numeric cursors resume after the whole revision.
 */
export async function readSyncJournalPage(
  dbOrTrx: Knex | Knex.Transaction,
  collection: string,
  cursor: { revision: number; id?: string },
  limit: number,
  scope = ''
): Promise<JournalPage> {
  let query = dbOrTrx(CHANGES)
    .where({ collection_id: collection, scope })
    .orderBy('revision')
    .orderBy('doc_id')
    .limit(limit);
  if (cursor.id !== undefined) {
    query = query.andWhere((builder) => {
      builder
        .where('revision', '>', cursor.revision)
        .orWhere((inner) => inner.where({ revision: cursor.revision }).andWhere('doc_id', '>', cursor.id as string));
    });
  } else {
    query = query.andWhere('revision', '>', cursor.revision);
  }
  const raw = await query.select('revision', 'doc_id', 'deleted');
  return {
    rows: raw.map((row) => ({
      revision: toNumber(row.revision),
      doc_id: String(row.doc_id),
      deleted: Number(row.deleted) === 1,
    })),
    lastRevision: await syncJournalLastRevision(dbOrTrx, collection),
  };
}

/**
 * Retention purge: removes journal rows older than the cutoff (maintenance OFF the write
 * paths — never called inside a business transaction). The cutoff must stay outside the
 * client's fullRefreshAfterMs window (30 days) so a returning device re-reads BEFORE its
 * tombstones are purged: 60 days is the documented default.
 */
export async function purgeSyncJournal(db: Knex, cutoff: Date): Promise<number> {
  const removed = await db(CHANGES).where('changed_at', '<', cutoff).delete();
  return Number(removed ?? 0);
}

/**
 * TEST-FIXTURE cleanup only (never a production path): removes the journal rows of the
 * given scopes (the suites that run their socle-stock writes on the CONFIGURED base own
 * their residue in afterAll, exactly like their other fixture rows). The state row and
 * its counter are deliberately NEVER lowered: a lower counter would re-issue revisions
 * some reader may already have consumed. The one-off gap left above the newest remaining
 * row is invisible to clients (cursors select rows, never counter positions) and cannot
 * happen on the production paths — the guarantee proven for `recordSyncChanges` holds
 * for every COMMITTED business write.
 */
export async function purgeSyncJournalScopes(db: Knex, collection: string, scopes: readonly string[]): Promise<void> {
  if (scopes.length === 0) return;
  await db(CHANGES).where({ collection_id: collection }).whereIn('scope', scopes).delete();
}
