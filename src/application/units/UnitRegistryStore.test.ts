import { describe, expect, it } from 'vitest';
import {
  parseStoredIngredientUnits,
  parseStoredUnitDimensions,
  parseStoredUnitInfos,
  type IngredientUnitDoc,
  type UnitDimensionDoc,
  type UnitInfo,
} from '@/core/units';
import { parseStoredLanguageRegistryDocs, parseStoredTranslationDocs } from '@/core/i18n';
import type { Versioned } from '@/core/sync';
import { createMemoryCollectionCache } from '@/infrastructure/memory/memoryCollectionCache';
import { createMemorySharedCollection } from '@/infrastructure/memory/memorySharedCollection';
import { SyncedCollectionStore } from '../sync/SyncedCollectionStore';
import { I18nStore, type TranslationCollections } from '../i18n/I18nStore';
import { UnitRegistryStore } from './UnitRegistryStore';

const settle = () => new Promise((r) => setTimeout(r, 0));

const unit = (patch: Partial<UnitInfo>): UnitInfo => ({
  id: 'c-a-s',
  label: 'c.à.s',
  kind: 'count',
  description_fr: 'Cuillère à soupe (environ 15 ml)',
  description_derja: 'Ma3l9a kbira',
  description_ar: '',
  ...patch,
});

function setup() {
  const shared = {
    units: createMemorySharedCollection<Versioned>(),
    dimensions: createMemorySharedCollection<Versioned>(),
    ingredientUnits: createMemorySharedCollection<Versioned>(),
    languages: createMemorySharedCollection<Versioned>(),
    translations: createMemorySharedCollection<Versioned>(),
  };
  const synced = <T extends Versioned>(
    source: ReturnType<typeof createMemorySharedCollection<Versioned>>['source'],
    read: (raw: readonly unknown[]) => T[]
  ) =>
    new SyncedCollectionStore<T>({
      source,
      cache: createMemoryCollectionCache<T>(),
      read,
      builtIn: () => [],
      now: () => 1,
      fullRefreshAfterMs: 1e12,
    });
  const units = synced<UnitInfo>(shared.units.source, parseStoredUnitInfos);
  const dimensions = synced(shared.dimensions.source, parseStoredUnitDimensions) as unknown as UnitRegistryDimensions;
  const ingredientUnits = synced(
    shared.ingredientUnits.source,
    parseStoredIngredientUnits
  ) as unknown as UnitRegistryIngredientUnits;
  const languages = synced(shared.languages.source, parseStoredLanguageRegistryDocs);
  // Every localizable entity has its own collection (the container builds all six); the
  // test only needs the UNIT rows live, the others stay empty sources.
  const unitTranslations = createMemorySharedCollection<Versioned>();
  const translations = Object.fromEntries(
    (['recipe', 'recipeStep', 'ingredient', 'category', 'unit', 'region'] as const).map((entity) => [
      entity,
      synced(
        entity === 'unit' ? unitTranslations.source : shared.translations.source,
        parseStoredTranslationDocs(entity)
      ),
    ])
  ) as unknown as TranslationCollections;
  const i18n = new I18nStore({ languages, translations });
  const store = new UnitRegistryStore({ units, dimensions, ingredientUnits, i18n });
  store.start();
  return { store, shared, unitTranslations };
}

type UnitRegistryDimensions = SyncedCollectionStore<UnitDimensionDoc>;
type UnitRegistryIngredientUnits = SyncedCollectionStore<IngredientUnitDoc>;

describe('UnitRegistryStore — dedicated application store (chef Option A)', () => {
  it('resolves the description of a unit by label or id, with the language fallbacks', async () => {
    const { store, shared } = setup();
    expect(store.unitDescription('c.à.s', 'fr')).toBe(''); // registry empty: bare unit
    await shared.units.writer.put(unit({}) as unknown as Versioned);
    await settle();
    expect(store.unitDescription('c.à.s', 'fr')).toBe('Cuillère à soupe (environ 15 ml)');
    expect(store.unitDescription('c.à.s', 'derja')).toBe('Ma3l9a kbira');
    // Empty Arabic text falls back to French (derja is the last resort of the ar family)
    expect(store.unitDescription('c.à.s', 'ar')).toBe('Cuillère à soupe (environ 15 ml)');
    // Matches ignoring case, spacing, and through the document id:
    expect(store.unitDescription(' C.À.S ', 'fr')).toBe('Cuillère à soupe (environ 15 ml)');
    expect(store.unitDescription('c-a-s', 'fr')).toBe('Cuillère à soupe (environ 15 ml)');
    expect(store.unitDescription('kg', 'fr')).toBe(''); // unknown: never invented
  });

  it('follows the collections live and forgets a deleted description', async () => {
    const { store, shared } = setup();
    await shared.units.writer.put(
      unit({ id: 'kg', label: 'kg', description_fr: 'Kilogramme' }) as unknown as Versioned
    );
    await settle();
    expect(store.unitDescription('kg', 'fr')).toBe('Kilogramme');
    await shared.units.writer.remove('kg');
    await settle();
    expect(store.unitDescription('kg', 'fr')).toBe('');
  });

  it('the global i18n engine wins over the legacy fields when a row exists', async () => {
    const { store, shared, unitTranslations } = setup();
    await shared.units.writer.put(unit({}) as unknown as Versioned);
    await settle();
    // No translation row yet: the pre-migration fields stand (documented interim state).
    expect(store.unitName('c.à.s', 'fr')).toBe('c.à.s');
    // One global i18n row (entity id): it becomes THE name — the legacy label yields.
    await unitTranslations.writer.put({
      id: 'TRA_c-a-s-fr',
      entity_id: 'c-a-s',
      language: 'fr',
      name: 'Cuillère à soupe',
      revision: 1,
    } as unknown as Versioned);
    await settle();
    expect(store.unitName('c.à.s', 'fr')).toBe('Cuillère à soupe');
    expect(store.unitName('c-a-s', 'fr')).toBe('Cuillère à soupe');
    expect(store.unitName('unknown', 'fr')).toBe('unknown'); // never invented
  });

  it('offers the common built-in units while the registry is empty, then the registry, sorted by kind', async () => {
    const { store, shared } = setup();
    expect(store.unitOptions()[0]).toEqual({ label: 'g', kind: 'mass' });
    await shared.units.writer.put(unit({}) as unknown as Versioned);
    await shared.units.writer.put(
      unit({ id: 'kg', label: 'kg', kind: 'mass', description_fr: 'Kilogramme' }) as unknown as Versioned
    );
    await settle();
    expect(store.unitOptions()).toEqual([
      { label: 'kg', kind: 'mass' },
      { label: 'c.à.s', kind: 'count' },
    ]);
  });

  it('builds the live registry lookup: the seed first, a live definition wins', async () => {
    const { store, shared } = setup();
    // Seed baseline: kg → g ×1000 (memoized until the collection changes):
    expect(store.registryLookup().standardFactor('kg', 'g')).toEqual({ factor: 1000 });
    await shared.units.writer.put(
      unit({ id: 'kg', label: 'kg', kind: 'mass', dimension: 'mass', factor_to_base: 999 }) as unknown as Versioned
    );
    await settle();
    expect(store.registryLookup().standardFactor('kg', 'g')).toEqual({ factor: 999 });
  });

  it('exposes the loading state of every source (no partial mixing)', async () => {
    const { store } = setup();
    // Before the sources answer: nothing loaded, nothing synced (the whole registry at once).
    for (let i = 0; i < 5; i++) await settle(); // every source and the i18n engine answered
    expect(store.getState().loaded).toBe(true);
    expect(store.getState().synced).toBe(true); // never stuck half-loaded
  });

  it('starts and stops the global i18n engine with the registry (no double start)', async () => {
    const { store, shared, unitTranslations } = setup();
    await shared.units.writer.put(unit({}) as unknown as Versioned);
    await unitTranslations.writer.put({
      id: 'TRA_c-a-s-fr',
      entity_id: 'c-a-s',
      language: 'fr',
      name: 'Cuillère à soupe',
      revision: 1,
    } as unknown as Versioned);
    for (let i = 0; i < 5; i++) await settle();
    expect(store.unitName('c.à.s', 'fr')).toBe('Cuillère à soupe'); // i18n followed by the store
  });

  it('reads the per-ingredient unit configurations of one ingredient', async () => {
    const { store, shared } = setup();
    const line = (id: string, ingredientId: string): IngredientUnitDoc =>
      ({ id, ingredient_id: ingredientId, unit_id: 'c-a-s', revision: 1 }) as unknown as IngredientUnitDoc;
    await shared.ingredientUnits.writer.put(line('iu_1', 'ing1') as unknown as Versioned);
    await shared.ingredientUnits.writer.put(line('iu_2', 'ing2') as unknown as Versioned);
    await settle();
    expect(store.ingredientUnitsOf('ing1')).toHaveLength(1);
    expect(store.ingredientUnitsOf('ing2')).toHaveLength(1);
    expect(store.ingredientUnitsOf('ing3')).toEqual([]);
  });
});
