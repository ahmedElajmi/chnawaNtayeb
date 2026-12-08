import type { ChangeCursor, StorageChanges, SyncCursor } from './types';
import { collectionSpec, type CollectionAccess } from './collections';
import { deriveWatermark, watermarkOf } from './watermark';
import type { RelationalSyncFarms } from '../referentials/referentialRepository';

/**
 * The batched change computation of the change feed: one call answers every collection the
 * client follows. The watermark makes an up-to-date client cost ZERO database queries; a
 * behind client costs one indexed query per late collection. A restart empties the
 * watermark: correctness never relies on it, only the shortcut does — the first poll
 * re-derives it from the revisions it read.
 *
 * GO L1: a relational farm rides the SAME call and the SAME cursor model. A migrated
 * collection (the farm owns it) is served from its domain source (the relational journal)
 * instead of the generic store; an owner-scoped feed (the stock) is served only with the
 * authenticated session's uid, never through the public gates. Resume-on-revision is
 * STRICT for both paths (everything after the cursor; a cursor past the newest revision
 * answers nothing — the documented parity with the engine, healed by the client's
 * full-refresh mechanisms).
 */
export async function computeChanges(
  clientRevisions: Record<string, ChangeCursor>,
  identity: Pick<CollectionAccess, 'read'>,
  store: {
    changes(name: string, cursor: ChangeCursor, limit: number): Promise<StorageChanges>;
  },
  /** The relational farms (owned collections + owner-scoped feeds), when mounted. */
  relational: RelationalSyncFarms = { collections: {}, ownerFeeds: [] },
  /** The uid of the authenticated session (owner-scoped feeds only; null = visitor). */
  uid: string | null = null
): Promise<Record<string, StorageChanges>> {
  const result: Record<string, StorageChanges> = {};
  // The client drives the list: only the collections it follows are queried, never the rest.
  for (const [name, sent] of Object.entries(clientRevisions)) {
    // Owner-scoped feeds first: they are not in the collection registry and their rows
    // answer ONLY to their owner's session (never an anonymous or foreign poll).
    const ownerFeed = relational.ownerFeeds.find((feed) => feed.name === name);
    if (ownerFeed) {
      const cursor: ChangeCursor =
        typeof sent === 'number'
          ? sent
          : typeof sent === 'object' && sent !== null && typeof (sent as SyncCursor).revision === 'number'
            ? sent
            : 0;
      result[name] = await ownerFeed.changes(uid, cursor, 300);
      continue;
    }
    const farm = relational.collections[name];
    const spec = collectionSpec(name);
    if (!farm && !spec) continue;
    if (spec && spec.read !== 'public' && (spec.read !== 'admin' || identity.read !== 'admin')) continue;
    const cursor: ChangeCursor =
      typeof sent === 'number'
        ? sent // legacy client: strict revision, exactly as before
        : typeof sent === 'object' && sent !== null && typeof (sent as SyncCursor).revision === 'number'
          ? sent
          : 0; // a malformed cursor is an unknown position: answer from the start
    const known = typeof cursor === 'number' ? cursor : cursor.revision;
    const watermark = watermarkOf(name);
    if (watermark !== null && known >= watermark && !farm) {
      // Fast path (generic store only): the write path already raised the watermark past
      // this client. A relational farm skips it: a journal coalescing could hide rows the
      // watermark wrongly swallows — correctness first, the journal query is tiny.
      continue;
    }
    const delta = farm ? await farm.changes(cursor, 300) : await store.changes(name, cursor, spec?.pageLimit ?? 100);
    deriveWatermark(name, delta.revision);
    result[name] = delta;
  }
  return result;
}
