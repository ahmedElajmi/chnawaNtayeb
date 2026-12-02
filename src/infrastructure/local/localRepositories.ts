import type { KitchenRepository, KitchenSyncLedger, UnsyncedOfflineChanges } from '@/application';
import type { DayPlan } from '@/core/planning';
import { DEFAULT_GROCERY_LIST_NAME, type GroceryList } from '@/core/grocery';
import { createId } from '@/core/shared';
import {
  EMPTY_ELEMENT_SET,
  compareVersions,
  mergeElementSets,
  mergeStockSections,
  newestVersion,
  parseElementSet,
  parseStockSection,
  parseStockSectionUnbounded,
  presenceEnvelope,
  presenceEntryId,
  presentIds,
  receiveVersion,
  SET_SECTIONS,
  stockDerivedPresence,
  stockEntryIsEnriched,
  stockRemovalTarget,
  stockWithinEntriesCap,
  tickClock,
  tombstonedFromEntry,
  tombstoneAllEntries,
  wrapLegacyList,
  type DeviceClock,
  type ElementSet,
  type ElementVersion,
  type SetSectionName,
  type StockSection,
  type StockWriteOutcome,
} from '@/core/kitchen';
import { type StoredGroceryLists, type StoredKitchenDoc, storage } from '@/infrastructure/local/storage';

/**
 * The user's kitchen data on this device, kept in one document per scope (an account uid,
 * or 'local' for a device used without an account). The first read of a scope adopts the
 * data written by earlier versions (unscoped keys) — read-only migration, nothing deleted.
 * A doc written before the named shopping lists (one `groceryList` + note + spend) is
 * migrated on its first read: the single list becomes the default-named list, and the
 * migrated shape is saved back right away so the migration runs only once.
 */

const EMPTY_DOC: StoredKitchenDoc = {
  favorites: [],
  weeklyPlan: [],
  groceryLists: undefined,
  sections: {},
  pending: [],
  preferencesSyncedAt: null,
  elements: {},
  stock: undefined,
  deviceClock: null,
  lastSyncedAt: null,
};

/** A fresh single empty list under the default name, active by definition. */
function freshGroceryLists(): StoredGroceryLists {
  const id = createId('grocery_list');
  return {
    lists: [{ id, name: DEFAULT_GROCERY_LIST_NAME, items: [], note: '', spent_tnd: null }],
    activeId: id,
  };
}

/** The kitchen data written by earlier versions (unscoped keys): read once, then only the
 * scoped doc is used. Takes the injected clock as its time source. Legacy stock structures
 * (fridge/pantry) are NOT adopted: the unified stock model starts empty — a pre-unification
 * device re-syncs its stock from the server. */
function migrateLegacyKitchen(at: number): StoredKitchenDoc {
  const favorites = storage.getFavorites();
  const weeklyPlan = storage.getWeeklyPlan();
  const groceryList = storage.getGroceryList();
  const hasLegacy = favorites.length > 0 || groceryList.length > 0;
  if (!hasLegacy) return { ...EMPTY_DOC, weeklyPlan, groceryLists: freshGroceryLists() };
  // Non-empty legacy sections count as changed now: they are pushed to the cloud once
  // the account syncs (the validated migration: the device sends its data up).
  const changed: string[] = [];
  if (favorites.length) changed.push('favorites');
  if (groceryList.length) changed.push('groceryLists');
  const sections: Record<string, number> = {};
  for (const name of changed) sections[name] = at;
  return {
    ...EMPTY_DOC,
    favorites,
    weeklyPlan,
    groceryLists: groceryList.length ? wrapLegacyGroceryList(groceryList, '', null) : freshGroceryLists(),
    sections,
    pending: changed,
  };
}

/** Wraps the legacy single list (items + note + spend) as the one default-named list. */
function wrapLegacyGroceryList(items: GroceryList['items'], note: string, spent: number | null): StoredGroceryLists {
  const id = createId('grocery_list');
  return { lists: [{ id, name: DEFAULT_GROCERY_LIST_NAME, items, note, spent_tnd: spent }], activeId: id };
}

export function createLocalKitchenRepository(
  scope: () => string,
  options: { now?: () => number; deviceId?: string } = {}
): KitchenRepository & { ledger: KitchenSyncLedger } {
  let suspended = false;
  const now = options.now ?? ((): number => Date.now());
  const clock = (d: StoredKitchenDoc): DeviceClock =>
    d.deviceClock ?? { physical: 0, counter: 0, device: options.deviceId ?? storage.deviceId() };
  const key = scope;
  const doc = (): StoredKitchenDoc => {
    let current = ensureElementState(storage.getKitchenDoc(key()) ?? migrateLegacyKitchen(now()), now());
    if (current.groceryLists) return current;
    // One-time migration of a doc written before the named lists: the legacy single list
    // (items, note, spend) becomes the default-named list, saved back right away so this
    // runs only once, and marked pending so the migrated lists reach the other devices.
    const lists = wrapLegacyGroceryList(
      current.groceryList ?? [],
      current.groceryNote ?? '',
      current.grocerySpent ?? null
    );
    const migrated: StoredKitchenDoc = {
      favorites: current.favorites,
      weeklyPlan: current.weeklyPlan,
      groceryLists: lists,
      stock: current.stock,
      sections: { ...current.sections, groceryLists: now() },
      pending: current.pending.includes('groceryLists') ? current.pending : [...current.pending, 'groceryLists'],
      preferencesSyncedAt: current.preferencesSyncedAt,
      elements: current.elements,
      deviceClock: current.deviceClock,
      lastSyncedAt: current.lastSyncedAt,
    };
    storage.saveKitchenDoc(key(), migrated);
    return migrated;
  };
  const withDoc = (update: (current: StoredKitchenDoc) => StoredKitchenDoc): void => {
    storage.saveKitchenDoc(key(), update(doc()));
  };
  /** Records a local change: time + pending flag, unless the save came from a merge. */
  const changed = (current: StoredKitchenDoc, section: string): StoredKitchenDoc => ({
    ...current,
    sections: suspended ? current.sections : { ...current.sections, [section]: now() },
    pending: suspended || current.pending.includes(section) ? current.pending : [...current.pending, section],
  });

  /** The newest version carried by a stock section (adoption keeps the device clock ahead
   *  of what it observed). */
  const newestStockVersion = (stock: StockSection): ElementVersion | null => {
    let newest: ElementVersion | null = null;
    for (const envelope of Object.values(stock)) {
      const versions: ElementVersion[] =
        envelope.state === 'active'
          ? envelope.removed
            ? [envelope.version, envelope.removed]
            : [envelope.version]
          : [envelope.version];
      for (const version of versions) {
        if (!newest || compareVersions(version, newest) > 0) newest = version;
      }
    }
    return newest;
  };

  /**
   * One device upgrade path: a document written before element sets existed holds lists without
   * version maps. Each list wraps once as its own tombstone-less element set (a pre-migration
   * deletion may reappear once per device — documented compromise of the migration).
   */
  function ensureElementState(d: StoredKitchenDoc, at: number): StoredKitchenDoc {
    let wrapped = false;
    const elements = { ...d.elements };
    for (const section of SET_SECTIONS) {
      if (elements[section]) continue;
      const list = d[section];
      if (list.length) {
        elements[section] = wrapLegacyList(list, d.sections[section] ?? at)!;
        wrapped = true;
      }
    }
    return wrapped ? { ...d, elements } : d;
  }

  /** Applies one local stock change: records the change (time + pending). The presence
   * list is always derived from the stock (nothing else to refresh in the unified model). */
  const withStockApplied = (d: StoredKitchenDoc, _at: number): StoredKitchenDoc => changed(d, 'stock');

  /** Re-creates the deterministic presence entry of one ingredient (a re-add after a
   * deletion is a legitimate new event: bare presence, fresh version — an enriched entry
   * never comes back from a re-add, it must be re-created on purpose). */
  const reAddPresence = (stock: StockSection, ingredientId: string, version: ElementVersion): StockSection => {
    const presenceKey = presenceEntryId(ingredientId);
    const existing = stock[presenceKey];
    if (existing?.state === 'active') return stock; // already present: nothing to add
    return { ...stock, [presenceKey]: presenceEnvelope(ingredientId, version) };
  };

  /**
   * Applies one local list change to a stock location (the diff of the visible lists
   * becomes envelopes): each added ingredient re-creates its deterministic presence entry,
   * each removed one tombstones the entry E3 targets (deterministic presence entry first,
   * else the newest `added_at` — one entry per action, never all). One clock tick per
   * change: the whole diff carries the same version (one user action).
   *
   * The change is validated BEFORE anything is written (nothing is persisted on a
   * refusal, the state stays exactly as it was):
   * - `enriched-entry` — a removal would tombstone an ACTIVE entry carrying KEPT optional
   *   properties (quantity, unit, permanent, exhausted_at, note): the toggle pipeline
   *   only speaks presence and would silently destroy that data (a tombstone carries no
   *   business data). The whole operation is refused; removing a BARE entry stays
   *   immediate.
   * - `entries-cap` — the addition would exceed the GLOBAL entry cap. Checked
   *   only when the operation ADDS at least one entry: a removal always stays possible,
   *   so a stock already over the cap (legacy data) stays reducible.
   */
  const withListChangeToStock = (
    current: StoredKitchenDoc,
    after: string[]
  ): StoredKitchenDoc | Extract<StockWriteOutcome, { ok: false }> => {
    const stockBefore = current.stock ?? {};
    const before = stockDerivedPresence(stockBefore);
    if (before.length === after.length && before.every((id, i) => id === after[i])) return current;
    const adds = after.filter((id) => !before.includes(id));
    // Enrichment guard first (more specific reason), computed on the CURRENT stock: the
    // removal targets do not depend on the adds (they are other ingredients' entries).
    for (const id of before) {
      if (after.includes(id)) continue;
      const target = stockRemovalTarget(stockBefore, id);
      if (!target) continue;
      const envelope = stockBefore[target];
      if (envelope?.state === 'active' && stockEntryIsEnriched(envelope.entry)) {
        return { ok: false, reason: 'enriched-entry' };
      }
    }
    const tick = tickClock(clock(current), now());
    let stock = stockBefore;
    for (const id of adds) {
      stock = reAddPresence(stock, id, tick.version);
    }
    for (const id of before) {
      if (after.includes(id)) continue;
      const target = stockRemovalTarget(stock, id);
      if (!target) continue;
      stock = { ...stock, [target]: tombstonedFromEntry(stock[target], tick.version) };
    }
    if (adds.length > 0 && !stockWithinEntriesCap(stock)) {
      return { ok: false, reason: 'entries-cap' };
    }
    return withStockApplied({ ...current, deviceClock: tick.clock, stock }, now());
  };

  /** Applies one local list change to a set section: the diff becomes versions (adds and
   * tombstones), so the change propagates — including its deletions — to the other devices. */
  const withListChange = (current: StoredKitchenDoc, section: SetSectionName, after: string[]): StoredKitchenDoc => {
    const before = current[section];
    if (before.length === after.length && before.every((id, i) => id === after[i])) return current;
    const state = ensureElementState(current, now());
    const set = state.elements[section] ?? EMPTY_ELEMENT_SET;
    const tick = tickClock(clock(state), now());
    let added = { ...set.added };
    let removed = { ...set.removed };
    for (const id of after) if (!before.includes(id)) added[id] = tick.version;
    for (const id of before) if (!after.includes(id)) removed[id] = tick.version;
    return {
      ...changed(
        { ...state, deviceClock: tick.clock, elements: { ...state.elements, [section]: { added, removed } } },
        section
      ),
      [section]: after,
    } as StoredKitchenDoc;
  };

  const repository = {
    /** The presence list derived from the stock (unified model: one list). */
    loadPresence: () => stockDerivedPresence(doc().stock ?? {}),
    savePresence: (ids: string[]): StockWriteOutcome => {
      const next = withListChangeToStock(doc(), ids);
      if ('reason' in next) return next; // refused: nothing was written, nothing to mark
      storage.saveKitchenDoc(key(), next);
      return { ok: true };
    },
    loadFavorites: () => doc().favorites,
    saveFavorites: (ids: string[]) => withDoc((d) => withListChange(d, 'favorites', ids)),
    loadWeeklyPlan: () => doc().weeklyPlan,
    saveWeeklyPlan: (plan: DayPlan[]) => withDoc((d) => changed({ ...d, weeklyPlan: plan }, 'weeklyPlan')),
    loadGroceryLists: () => doc().groceryLists ?? freshGroceryLists(),
    saveGroceryLists: (state: StoredGroceryLists) =>
      withDoc((d) => changed({ ...d, groceryLists: state }, 'groceryLists')),
    elementSet: (section: SetSectionName): ElementSet => doc().elements[section] ?? EMPTY_ELEMENT_SET,

    /** The stock of entries of this scope (lot F1 § 4.3): one canonical envelope per entry id. */
    loadStock: (): StockSection => doc().stock ?? {},

    /** Replaces the whole stock (backup restore): read UNBOUNDED (lot F1 A4, chef decision
     *  AR-1 option α): the caps are an admission policy, not a filter of what the user holds.
     *  A restore of a backup exceeding the caps restores EVERYTHING (no partial restore, no
     *  silent loss); the explicit refusal keeps happening at the sources that own it (server
     *  caps on push, bounded adoption of server data). A malformed value is refused, nothing
     *  stored. A restore of an empty stock is legitimate (wipes the location lists). */
    saveStock: (stock: StockSection): void =>
      withDoc((d) => {
        const parsed = parseStockSectionUnbounded(stock);
        if (!parsed) return d; // malformed external data: read, refused, nothing stored
        return withStockApplied({ ...d, stock: parsed }, now());
      }),

    /** Merges a stock section adopted from the server: the envelopes reconcile by HLC version
     *  (a deletion travels with its tombstone, an enriched entry is never impoverished). */
    mergeStock: (remote: StockSection): void =>
      withDoc((d) => {
        const parsed = parseStockSection(remote);
        if (!parsed) return d; // malformed external data: read, refused, nothing stored
        const observed = newestStockVersion(parsed);
        const deviceClock = observed ? receiveVersion(clock(d), observed) : d.deviceClock;
        return { ...d, deviceClock, stock: mergeStockSections(d.stock ?? {}, parsed) };
      }),

    /** Explicit global clear of the whole stock: tombstones of EVERY active entry with one
     * clock tick (one user action) — distinct from a single removal (E3, one entry per action). */
    clearStock: (): void =>
      withDoc((d) => {
        const tick = tickClock(clock(d), now());
        const stock = tombstoneAllEntries(d.stock ?? {}, tick.version);
        if (stock === d.stock) return d; // nothing active: nothing to clear
        return withStockApplied({ ...d, deviceClock: tick.clock, stock }, now());
      }),

    /** The server's version maps merge into this device's own (newest per entry wins); the
     * visible list is recomputed from the merged maps — deletions travel with their tombstone. */
    mergeElementSet: (section: SetSectionName, remote: ElementSet): void =>
      withDoc((d) => {
        const parsed = parseElementSet(remote);
        if (!parsed) return d; // malformed external data: read, refused, nothing stored
        const state = ensureElementState(d, now());
        const merged = mergeElementSets(state.elements[section] ?? EMPTY_ELEMENT_SET, parsed);
        const observed = newestVersion(parsed);
        const deviceClock = observed ? receiveVersion(clock(state), observed) : state.deviceClock;
        return {
          ...state,
          deviceClock,
          favorites: presentIds(merged),
          elements: { ...state.elements, [section]: merged },
        } as StoredKitchenDoc;
      }),

    /** Empties the whole kitchen document of this scope (a device that has not synced within
     * the tombstone retention re-adopts the server document instead of resurrecting an element).
     * The device clock is kept: this device never issues a version older than one it issued. */
    resetLocal: (): void =>
      withDoc((d) => ({
        ...EMPTY_DOC,
        // Lot F1 § 6.3: the stock is emptied with the rest of the document; the HLC device
        // clock is kept — this device never issues a version older than one it issued.
        stock: undefined,
        deviceClock: d.deviceClock,
        lastSyncedAt: d.lastSyncedAt,
      })),
  };

  /** Sync bookkeeping over the same document (exported as its own port). */
  const ledger: KitchenSyncLedger = {
    hasData: () => {
      const current = doc();
      if (current.favorites.length) return true;
      if (current.groceryLists?.lists.some((list) => list.items.length > 0)) return true;
      return Boolean(current.stock && Object.keys(current.stock).length > 0);
    },
    pending: () => doc().pending,
    sectionTimes: () => doc().sections,
    preferencesChangedAt: () => storage.preferencesUpdatedAt(),
    preferencesSyncedAt: () => doc().preferencesSyncedAt,
    confirm: (sections: string[]) =>
      withDoc((d) => ({ ...d, pending: d.pending.filter((s) => !sections.includes(s)) })),
    confirmPreferences: (at: number) => withDoc((d) => ({ ...d, preferencesSyncedAt: at })),
    setSectionTime: (section: string, at: number) =>
      withDoc((d) => ({ ...d, sections: { ...d.sections, [section]: at } })),
    lastSyncedAt: () => doc().lastSyncedAt,
    recordSynced: (at: number) => withDoc((d) => ({ ...d, lastSyncedAt: at })),
    suspend: () => {
      const was = suspended;
      suspended = true;
      return () => {
        suspended = was;
      };
    },
    // Lot F1 D3 (P1): the offline changes a stale device could not push are archived in
    // their OWN storage key — they survive the resetLocal wipe, are never re-emitted
    // automatically and stay available for the interface to show what was not synced.
    unsyncedArchive: () => storage.getKitchenUnsynced(key()),
    archiveUnsyncedChanges: (snapshot: UnsyncedOfflineChanges): boolean => storage.saveKitchenUnsynced(key(), snapshot),
    discardUnsyncedArchive: () => storage.clearKitchenUnsynced(key()),
  };

  return { ...repository, ledger };
}
