import { describe, expect, it } from 'vitest';
import { parseStoredIngredients, parseStoredRecipes, type Ingredient, type Recipe } from '@/core/catalog';
import { parseStoredTargetUnits, type TargetUnit } from '@/core/units';
import type { Versioned } from '@/core/sync';
import { createMemoryCollectionCache } from '@/infrastructure/memory/memoryCollectionCache';
import { createMemorySharedCollection } from '@/infrastructure/memory/memorySharedCollection';
import { SyncedCollectionStore } from '../sync/SyncedCollectionStore';
import { CatalogStore } from './CatalogStore';

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const sharedRecipes = createMemorySharedCollection<Recipe>();
  const sharedIngredients = createMemorySharedCollection<Ingredient>();
  const sharedUnits = createMemorySharedCollection<TargetUnit>();
  const synced = <T extends Versioned>(
    shared: ReturnType<typeof createMemorySharedCollection<T>>,
    read: (raw: readonly unknown[]) => T[]
  ) =>
    new SyncedCollectionStore<T>({
      source: shared.source,
      cache: createMemoryCollectionCache<T>(),
      read,
      builtIn: () => [],
      now: () => 1,
      fullRefreshAfterMs: 1e12,
    });
  const store = new CatalogStore(
    synced(sharedRecipes, parseStoredRecipes),
    synced(sharedIngredients, parseStoredIngredients),
    synced(sharedUnits, parseStoredTargetUnits)
  );
  store.start();
  return { store, sharedUnits };
}

describe('CatalogStore', () => {
  it('exposes the live unit list for the backoffice registry editor', async () => {
    const { store, sharedUnits } = setup();
    expect(store.getState().units).toEqual([]);
    await sharedUnits.writer.put({ id: 'UNT_1', code: 'TABLESPOON', is_active: true });
    await settle();
    expect(store.getState().units).toHaveLength(1);
  });
});
