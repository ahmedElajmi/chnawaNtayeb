import { beforeEach, describe, expect, it } from 'vitest';
import type { KitchenRepository } from '@/application';
import type { DayPlan } from '@/core/planning';
import {
  activeEnvelope,
  presenceEntryId,
  stockDerivedPresence,
  tombstoneEnvelope,
  withinStockCaps,
  STOCK_LIMITS,
  type ElementVersion,
  type StockEntry,
  type StockSection,
} from '@/core/kitchen';

/**
 * Behaviour every KitchenRepository adapter must have, whatever the storage. A new adapter
 * runs this suite in its own test file:
 *   describeKitchenRepository('my adapter', () => createMyAdapter());
 *
 * The factory must hand back a FRESH state every call (an empty stock, no leftovers from
 * the previous test): the contract is written instance-scoped, persistence across
 * instances belongs to each adapter's own tests.
 *
 * The stock rules asserted here mirror the core contract (src/core/kitchen/entries):
 * deterministic presence entries, one active entry per (location, ingredient), caps
 * checked before anything is written, enriched entries never destroyed by the toggle
 * pipeline, deletions travelling as tombstones, malformed external data never stored.
 */
export function describeKitchenRepository(name: string, create: () => KitchenRepository) {
  describe(`KitchenRepository contract: ${name}`, () => {
    let repo: KitchenRepository;
    beforeEach(() => {
      repo = create();
    });

    const version = (physical: number, device = 'contract', counter = 0): ElementVersion => ({
      physical,
      counter,
      device,
    });

    const bareEntry = (location: 'fridge' | 'pantry', ingredientId: string, physical: number): StockEntry => ({
      id: presenceEntryId(location, ingredientId),
      ingredient_id: ingredientId,
      location,
      origin: 'manual',
      added_at: new Date(physical).toISOString(),
    });

    const sectionOf = (...entries: [string, StockSection[string]][]): StockSection =>
      Object.fromEntries(entries) as StockSection;

    it('starts empty (no stock, no lists, one grocery list)', () => {
      expect(repo.loadFridge()).toEqual([]);
      expect(repo.loadPantry()).toEqual([]);
      expect(repo.loadFavorites()).toEqual([]);
      expect(Object.keys(repo.loadStock())).toEqual([]);
      expect(repo.loadWeeklyPlan()).toEqual(expect.any(Array));
      const grocery = repo.loadGroceryLists();
      expect(grocery.lists.length).toBeGreaterThanOrEqual(1);
    });

    it('saves and re-reads the fridge and the pantry lists', () => {
      expect(repo.saveFridge(['ing1', 'ing2'])).toEqual({ ok: true });
      expect(repo.savePantry(['ing3'])).toEqual({ ok: true });
      expect(repo.loadFridge()).toEqual(['ing1', 'ing2']);
      expect(repo.loadPantry()).toEqual(['ing3']);
      // Removing an ingredient: the list reflects it, the stock keeps a tombstone
      expect(repo.saveFridge(['ing1'])).toEqual({ ok: true });
      expect(repo.loadFridge()).toEqual(['ing1']);
      const tombstoned = repo.loadStock()[presenceEntryId('fridge', 'ing2')];
      expect(tombstoned?.state).toBe('tombstoned');
    });

    it('stores one deterministic bare presence entry per (location, ingredient)', () => {
      repo.saveFridge(['ing1']);
      const envelope = repo.loadStock()[presenceEntryId('fridge', 'ing1')];
      expect(envelope?.state).toBe('active');
      if (envelope?.state !== 'active') return;
      expect(envelope.entry.ingredient_id).toBe('ing1');
      expect(envelope.entry.location).toBe('fridge');
      expect(envelope.entry.origin).toBe('manual');
      expect(envelope.entry.quantity).toBeUndefined(); // presence first, nothing invented
    });

    it('re-adds a removed ingredient as a fresh bare active entry', () => {
      repo.saveFridge(['ing1']);
      repo.saveFridge([]);
      expect(repo.loadFridge()).toEqual([]);
      expect(repo.saveFridge(['ing1'])).toEqual({ ok: true });
      const envelope = repo.loadStock()[presenceEntryId('fridge', 'ing1')];
      expect(envelope?.state).toBe('active');
      if (envelope?.state !== 'active') return;
      expect(envelope.entry.quantity).toBeUndefined();
      expect(envelope.version.counter).toBeGreaterThanOrEqual(0);
    });

    it('preserves every kept property of an enriched entry on a presence add', () => {
      const key = presenceEntryId('pantry', 'ing9');
      repo.saveStock(
        sectionOf([
          key,
          activeEnvelope(
            {
              ...bareEntry('pantry', 'ing9', 5_000),
              quantity: 2,
              unit: 'kg',
              note: 'paquet entamé',
            },
            version(5_000)
          ),
        ])
      );
      expect(repo.savePantry(['ing3', 'ing9'])).toEqual({ ok: true });
      const envelope = repo.loadStock()[key];
      expect(envelope?.state).toBe('active');
      if (envelope?.state !== 'active') return;
      expect(envelope.entry.quantity).toBe(2);
      expect(envelope.entry.unit).toBe('kg');
      expect(envelope.entry.note).toBe('paquet entamé');
      // The derived list follows the stock's insertion order (the enriched entry was
      // seeded first, the bare add is appended), never the argument order
      expect(repo.loadPantry()).toEqual(['ing9', 'ing3']);
    });

    it('refuses the removal of an enriched entry and writes nothing', () => {
      const key = presenceEntryId('pantry', 'ing9');
      const enriched = activeEnvelope(
        { ...bareEntry('pantry', 'ing9', 5_000), quantity: 2, unit: 'kg' },
        version(5_000)
      );
      repo.saveStock(sectionOf([key, enriched]));
      expect(repo.loadPantry()).toEqual(['ing9']);
      const outcome = repo.savePantry([]);
      expect(outcome).toEqual({ ok: false, reason: 'enriched-entry' });
      // The state is exactly as it was: the list still shows the ingredient, the entry
      // keeps its data, no tombstone was written.
      expect(repo.loadPantry()).toEqual(['ing9']);
      expect(repo.loadStock()[key]).toEqual(enriched);
    });

    it('refuses an addition beyond the entry cap of the location and writes nothing', () => {
      const stock: StockSection = {};
      const ids: string[] = [];
      for (let i = 0; i < STOCK_LIMITS.entries; i++) {
        const id = `ing${i}`;
        ids.push(id);
        stock[presenceEntryId('fridge', id)] = activeEnvelope(bareEntry('fridge', id, i + 1), version(i + 1));
      }
      repo.saveStock(stock);
      expect(repo.loadFridge()).toHaveLength(STOCK_LIMITS.entries);
      const before = repo.loadStock();
      expect(repo.saveFridge([...ids, 'extra'])).toEqual({ ok: false, reason: 'entries-cap' });
      expect(repo.loadFridge()).toHaveLength(STOCK_LIMITS.entries);
      expect(repo.loadStock()).toEqual(before);
      // A removal always stays possible: an over-cap stock stays reducible
      expect(repo.saveFridge(ids.slice(1))).toEqual({ ok: true });
      expect(repo.loadFridge()).toHaveLength(STOCK_LIMITS.entries - 1);
    });

    it('clears one location only', () => {
      repo.saveFridge(['ing1']);
      repo.savePantry(['ing3']);
      repo.clearStockLocation('fridge');
      expect(repo.loadFridge()).toEqual([]);
      expect(repo.loadPantry()).toEqual(['ing3']);
      expect(stockDerivedPresence(repo.loadStock(), 'pantry')).toEqual(['ing3']);
    });

    it('merges a remote stock: the newer version wins, deletions travel', () => {
      const key = presenceEntryId('fridge', 'ing1');
      repo.saveStock(sectionOf([key, activeEnvelope(bareEntry('fridge', 'ing1', 1_000), version(1_000))]));
      // A newer remote write replaces the local envelope entirely (whole writes, no fusion)
      repo.mergeStock(
        sectionOf([
          key,
          activeEnvelope({ ...bareEntry('fridge', 'ing1', 2_000), quantity: 3, unit: 'kg' }, version(2_000)),
        ])
      );
      const envelope = repo.loadStock()[key];
      expect(envelope?.state).toBe('active');
      if (envelope?.state !== 'active') return;
      expect(envelope.entry.quantity).toBe(3);
      // An older remote write loses: the newer envelope is still the one stored
      repo.mergeStock(sectionOf([key, activeEnvelope(bareEntry('fridge', 'ing1', 500), version(500))]));
      expect(repo.loadStock()[key]).toEqual(envelope);
      // A second ingredient arrives through a merge too (saveStock REPLACES the whole
      // section: it is the backup-restore path, not an incremental add)
      const other = presenceEntryId('fridge', 'ing2');
      repo.mergeStock(sectionOf([other, activeEnvelope(bareEntry('fridge', 'ing2', 3_000), version(3_000))]));
      expect(repo.loadFridge()).toEqual(['ing1', 'ing2']);
      // A remote deletion propagates through its tombstone
      repo.mergeStock(
        sectionOf([
          other,
          tombstoneEnvelope({ id: other, ingredient_id: 'ing2', location: 'fridge' }, version(4_000)),
        ])
      );
      expect(repo.loadFridge()).toEqual(['ing1']);
    });

    it('never lets a legacy bare candidate impoverish a stored enriched entry', () => {
      const key = presenceEntryId('pantry', 'ing9');
      const enriched = activeEnvelope(
        { ...bareEntry('pantry', 'ing9', 9_000), quantity: 4, unit: 'l' },
        version(9_000)
      );
      repo.saveStock(sectionOf([key, enriched]));
      // A legacy element set re-adding the same ingredient (older version) must not
      // replace the business data with a bare presence entry
      repo.mergeElementSet('pantry', { added: { ing9: version(1_000) }, removed: {} });
      const envelope = repo.loadStock()[key];
      expect(envelope?.state).toBe('active');
      if (envelope?.state !== 'active') return;
      expect(envelope.entry.quantity).toBe(4);
      expect(repo.loadPantry()).toEqual(['ing9']);
    });

    it('propagates a remote element-set deletion to the stock and the list', () => {
      repo.saveFridge(['ing1']);
      // The remote tombstone must be NEWER than the local entry (issued by the device clock)
      repo.mergeElementSet('fridge', {
        added: {},
        removed: { ing1: version(1_800_000_000_000, 'remote') },
      });
      expect(repo.loadFridge()).toEqual([]);
      expect(repo.loadStock()[presenceEntryId('fridge', 'ing1')]?.state).toBe('tombstoned');
    });

    it('ignores malformed external data without storing anything', () => {
      repo.saveFridge(['ing1']);
      const before = repo.loadStock();
      repo.mergeStock({ garbage: true } as never);
      repo.mergeElementSet('fridge', 'not-a-set' as never);
      expect(repo.loadStock()).toEqual(before);
      expect(repo.loadFridge()).toEqual(['ing1']);
    });

    it('restores a whole stock through saveStock, every kept property included', () => {
      const keyA = presenceEntryId('fridge', 'ing1');
      const keyB = presenceEntryId('pantry', 'ing2');
      const restored: StockSection = {
        [keyA]: activeEnvelope({ ...bareEntry('fridge', 'ing1', 1_000), note: 'x' }, version(1_000)),
        [keyB]: activeEnvelope(
          { ...bareEntry('pantry', 'ing2', 2_000), permanent: true, exhausted_at: '2026-11-20' },
          version(2_000)
        ),
      };
      repo.saveStock(restored);
      const loaded = repo.loadStock();
      expect(loaded[keyA]?.state).toBe('active');
      expect(loaded[keyB]?.state).toBe('active');
      if (loaded[keyA]?.state !== 'active' || loaded[keyB]?.state !== 'active') return;
      expect(loaded[keyA].entry.note).toBe('x');
      expect(loaded[keyB].entry.permanent).toBe(true);
      expect(loaded[keyB].entry.exhausted_at).toBe('2026-11-20');
      expect(withinStockCaps(loaded)).toBe(true);
    });

    it('refuses a malformed saveStock and keeps the stored stock', () => {
      repo.saveFridge(['ing1']);
      const before = repo.loadStock();
      repo.saveStock('not-a-section' as never);
      expect(repo.loadStock()).toEqual(before);
    });

    it('resets the whole kitchen state', () => {
      repo.saveFridge(['ing1']);
      repo.saveFavorites(['r1']);
      repo.saveWeeklyPlan([]);
      repo.resetLocal();
      expect(repo.loadFridge()).toEqual([]);
      expect(repo.loadPantry()).toEqual([]);
      expect(Object.keys(repo.loadStock())).toEqual([]);
      expect(repo.loadFavorites()).toEqual([]);
      expect(repo.loadWeeklyPlan()).toEqual([]);
    });

    it('round-trips favorites, the weekly plan and the grocery lists', () => {
      repo.saveFavorites(['r1', 'r2']);
      expect(repo.loadFavorites()).toEqual(['r1', 'r2']);
      const plan: DayPlan[] = [
        {
          day_id: 'mon',
          day_name_fr: 'Lundi',
          day_name_derja: 'Lundi',
          day_name_ar: 'الاثنين',
          lunch: { plat_id: 'r1' },
          dinner: {},
        },
      ];
      repo.saveWeeklyPlan(plan);
      expect(repo.loadWeeklyPlan()).toEqual(plan);
      const grocery = repo.loadGroceryLists();
      repo.saveGroceryLists({ lists: grocery.lists, activeId: grocery.activeId });
      expect(repo.loadGroceryLists()).toEqual(grocery);
      // The element set of a set section carries the versions of its elements
      repo.saveFavorites(['r3']);
      const set = repo.elementSet('favorites');
      expect(Object.keys(set.added)).toContain('r3');
    });
  });
}
