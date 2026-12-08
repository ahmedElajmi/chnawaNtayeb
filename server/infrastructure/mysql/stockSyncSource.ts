import type { Knex } from 'knex';
import { normalizeCursor, type SyncCursor } from '../../storage/types';
import { readSyncJournalPage } from './syncChanges';
import type { OwnerScopedFeed } from '../../referentials/referentialRepository';

/**
 * The owner-scoped feed of the stock (GO L1 — the stock rides the common mechanisms): the
 * stock mutations already write the relational journal (`stockRepository.ts`, collection
 * `stock`, scope = the owner uid, write + journal in the same transaction); this source
 * ONLY SERVES it, filtered by the uid of the authenticated session. It is NEVER reachable
 * through the generic public gates — an anonymous request or another uid's session gets an
 * empty page (owner isolation, SOC-9 again, on the sync channel).
 *
 * The document shape (the future client contract, documented in the L1 evolution report):
 * `{ id: ingredientId, ingredient_id, quantity, unit_id, created_at, updated_at, revision }`
 * — `id` is the ingredient id (one entry per (user, ingredient), SOC-1); `revision` is the
 * journal revision stamped at the entry's last write; a removal arrives as an item
 * `{ id, deleted: true, revision }` (the tombstone of the strict resume protocol).
 */

const STOCK_COLLECTION = 'stock';

/** The journal doc_id of one stock entry: `uid:ingredientId` (the socle uid never holds
 *  the separator — the ':' is safe). ~22 + 1 + 64 fits the VARCHAR(160) doc_id column. */
export const stockDocId = (userId: string, ingredientId: string): string => `${userId}:${ingredientId}`;

const number = (value: unknown): number => Number(value ?? 0) || 0;

export function createMysqlStockSyncSource(db: Knex): OwnerScopedFeed {
  return {
    name: STOCK_COLLECTION,

    /** The change feed of ONE account's stock (the strict resume protocol, same cursor
     *  shape as the shared collections). */
    async changes(uid, cursor, limit) {
      // No session, no feed: the owner-scoped rows are never served to anyone else.
      if (!uid) return { items: [], removedIds: [], revision: 0 };
      const normalized: SyncCursor = normalizeCursor(cursor);
      const page = await readSyncJournalPage(db, STOCK_COLLECTION, normalized, limit, uid);
      // THE coalescing rule (same as the referential farms): the doc's LAST row in the
      // page is its state — put then delete feeds ONLY the tombstone.
      const status = new Map<string, { revision: number; deleted: boolean }>();
      for (const row of page.rows) {
        status.set(row.doc_id, { revision: row.revision, deleted: row.deleted });
      }
      const liveIds = [...status.entries()].filter(([, state]) => !state.deleted).map(([docId]) => docId);
      // The journal doc_id is `uid:ingredientId` — the ingredient id is its right half.
      const ingredientIds = liveIds.map((docId) => docId.split(':')[1] ?? docId);
      const entries = new Map<string, Record<string, unknown>>();
      if (ingredientIds.length > 0) {
        const rows = await db('stock_entries')
          .whereIn('ingredient_id', ingredientIds)
          .andWhere({ user_id: uid })
          .select('ingredient_id', 'quantity', 'unit_id', 'created_at', 'updated_at');
        for (const row of rows as Array<Record<string, unknown>>) {
          entries.set(String(row.ingredient_id), {
            id: String(row.ingredient_id),
            ingredient_id: String(row.ingredient_id),
            quantity: row.quantity === null ? null : number(row.quantity),
            unit_id: row.unit_id === null ? null : String(row.unit_id),
            created_at: (row.created_at as Date).toISOString(),
            updated_at: (row.updated_at as Date).toISOString(),
          });
        }
      }
      const items: Record<string, unknown>[] = [];
      for (const [docId, state] of status) {
        const ingredientId = docId.split(':')[1] ?? docId;
        if (state.deleted || !entries.has(ingredientId)) {
          items.push({ id: ingredientId, deleted: true, revision: state.revision });
        } else {
          items.push({ ...entries.get(ingredientId)!, revision: state.revision });
        }
      }
      items.sort((a, b) => number(a.revision) - number(b.revision) || String(a.id).localeCompare(String(b.id)));
      const lastRow = page.rows[page.rows.length - 1];
      const cursorNext: SyncCursor | undefined =
        lastRow !== undefined ? { revision: lastRow.revision, id: lastRow.doc_id } : undefined;
      return {
        items,
        removedIds: [],
        revision: Math.max(number(normalized.revision), page.lastRevision),
        ...(cursorNext ? { cursor: cursorNext } : {}),
        ...(page.rows.length >= limit ? { more: true } : {}),
      };
    },
  };
}
