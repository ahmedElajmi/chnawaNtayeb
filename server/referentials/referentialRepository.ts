import type { ChangeCursor, StorageChanges } from '../storage/types';

/**
 * The port of the RELATIONAL synchronization sources (GO L1): how a migrated domain
 * exposes its change feed and its writes to the SAME endpoints the generic DataStore
 * served — one protocol (`/api/data/*`), one cursor model, no second synchronization.
 *
 * The routes keep their gates (identity, writable specs, sensitive step-up) BEFORE
 * calling a source; the source owns its business tables, its transaction atomicity and
 * its journal rows (write + journal in the SAME transaction, cursor guarantee of
 * `syncChanges.ts`).
 */

export interface RelationalCollectionSource {
  /**
   * The change feed page after a cursor, in the exact `StorageChanges` shape the client
   * applies (items written or tombstoned; `removedIds` unused — deletions travel as
   * `{ deleted: true }` items; `revision` = newest committed revision known; `cursor` =
   * the composite position to pass back; `more` = page limit reached).
   */
  changes(cursor: ChangeCursor, limit: number): Promise<StorageChanges>;

  /** One document by id (business shape, revision included), null when absent. */
  get(id: string): Promise<Record<string, unknown> | null>;

  /** Every live id of the collection (the replace endpoints compute their tombstones). */
  ids(): Promise<string[]>;

  /**
   * Writes the final state of one document: one atomic transaction (business rows +
   * journal rows), returns the revision assigned. The document arrives ALREADY parsed
   * and validated by the collection spec (the core is the rule source).
   */
  put(id: string, doc: Record<string, unknown>): Promise<number>;

  /** Removes one document and records its tombstone; returns the revision assigned. */
  remove(id: string): Promise<number>;

  /**
   * Equality query fallback for the tiny collections (the generic `where` endpoint).
   * Optional: a source without it answers nothing to `where`.
   */
  findWhere?(field: string, value: string, limit: number): Promise<Record<string, unknown>[]>;
}

/**
 * A user-scoped feed (the stock): its journal rows are filtered by the uid of the
 * authenticated session and are NEVER served through the generic public gates — the
 * routes call it with the session's uid only (`null` answers an empty page).
 */
export interface OwnerScopedFeed {
  readonly name: string;
  changes(uid: string | null, cursor: ChangeCursor, limit: number): Promise<StorageChanges>;
}

/** What the app hands to the data routes: the migrated collections plus the scoped feeds. */
export interface RelationalSyncFarms {
  readonly collections: Readonly<Record<string, RelationalCollectionSource>>;
  readonly ownerFeeds: readonly OwnerScopedFeed[];
}

export const EMPTY_FARMS: RelationalSyncFarms = { collections: {}, ownerFeeds: [] };
