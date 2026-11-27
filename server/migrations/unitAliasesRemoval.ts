/**
 * Removal migration of the legacy `unit_aliases` structure (chef decision 27/11): the
 * whole PERSISTED structure is removed — every alias document leaves the live state, the
 * strict resolution that replaces it is the central registry (id, code, symbol,
 * localized names) + the runtime alias tokens derived from the code's tables (nothing
 * stored). The runtime tokens are NOT touched.
 *
 * Guarantees (same conventions as `regionIdMigration`):
 * - read-only inventory FIRST, then removal (the archived backup is the rollback);
 * - **contract-level removal**: through the DataStore port the removal is the documented
 *   deletion marker (logical deletion, identical semantics on Firestore AND SQL — the
 *   portable guarantee). The PHYSICAL purge of the collection itself is an adapter-level
 *   step of the execution campaign (Firestore admin API), documented there — never part
 *   of the portable contract;
 * - idempotent: a completion marker persisted in the `migration_unit_ids` artifact
 *   family (id `ALIASES_REMOVAL_COMPLETED`) — a second run writes NOTHING;
 * - resumable: the marker is written LAST — an interruption before it leaves the
 *   removal re-runnable;
 * - scoped: ONLY `unit_aliases` documents and the completion marker — no other
 *   collection is read or written;
 * - reversible: the report carries every removed document verbatim (restore = put back).
 */

import type { DataStore } from '../storage/types';

/** The completion marker id (no `__…__`, no `/`, within the id contract). */
export const UNIT_ALIASES_MARKER_ID = 'ALIASES_REMOVAL_COMPLETED';

/** One line of the removal report: the document removed verbatim (rollback artifact). */
export interface RemovedAliasLine {
  id: string;
  document: Record<string, unknown>;
}

export interface UnitAliasesRemovalReport {
  /** Alias documents read before removal (0 when the collection is already empty). */
  documentsRead: number;
  /** Alias documents that left the live state (deletion markers published). */
  documentsRemoved: number;
  /** True when the completion marker already stood (idempotent second run). */
  alreadyCompleted: boolean;
  /** True when no live alias document remains (deletion markers excluded). */
  collectionEmpty: boolean;
  /** Every removed document verbatim, for rollback. */
  removed: RemovedAliasLine[];
}

/** The LIVE alias documents (deletion markers excluded). */
const liveAliasIds = async (store: DataStore): Promise<string[]> => {
  const ids = await store.ids('unit_aliases');
  const live: string[] = [];
  for (const id of ids) {
    const doc = (await store.get('unit_aliases', id)) as Record<string, unknown> | null;
    if (doc && doc.deleted !== true) live.push(id);
  }
  return live;
};

/**
 * Removes the legacy `unit_aliases` structure of ONE space:
 * 1. the completion marker stands → nothing to do (idempotent second run);
 * 2. otherwise: read every live alias document verbatim, publish its deletion marker,
 *    write the completion marker LAST;
 * 3. verify no live document remains (integrity).
 * No other collection is read or written.
 */
export const removeUnitAliases = async (store: DataStore): Promise<UnitAliasesRemovalReport> => {
  const report: UnitAliasesRemovalReport = {
    documentsRead: 0,
    documentsRemoved: 0,
    alreadyCompleted: false,
    collectionEmpty: false,
    removed: [],
  };

  const marker = (await store.get('migration_unit_ids', UNIT_ALIASES_MARKER_ID)) as Record<string, unknown> | null;
  if (marker && marker.deleted !== true) {
    report.alreadyCompleted = true;
    report.collectionEmpty = (await liveAliasIds(store)).length === 0;
    return report;
  }

  const ids = await liveAliasIds(store);
  report.documentsRead = ids.length;
  for (const id of ids) {
    const doc = (await store.get('unit_aliases', id)) as Record<string, unknown> | null;
    if (doc) report.removed.push({ id, document: doc });
    await store.remove('unit_aliases', id);
    report.documentsRemoved++;
  }
  // The marker goes LAST: an interruption before it leaves the removal re-runnable.
  await store.put('migration_unit_ids', UNIT_ALIASES_MARKER_ID, {
    id: UNIT_ALIASES_MARKER_ID,
    removed_count: report.documentsRemoved,
  });

  report.collectionEmpty = (await liveAliasIds(store)).length === 0;
  return report;
};

/** Integrity check after a removal: the marker stands AND no live alias document remains. */
export const verifyUnitAliasesRemoval = async (store: DataStore): Promise<{ ok: boolean; problems: string[] }> => {
  const problems: string[] = [];
  const marker = (await store.get('migration_unit_ids', UNIT_ALIASES_MARKER_ID)) as Record<string, unknown> | null;
  if (!marker || marker.deleted === true) problems.push('completion marker missing');
  const live = await liveAliasIds(store);
  if (live.length > 0) problems.push(`${live.length} live alias documents remain`);
  return { ok: problems.length === 0, problems };
};
