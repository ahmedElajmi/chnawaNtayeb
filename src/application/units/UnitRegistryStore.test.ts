import { describe, expect, it } from 'vitest';
import {
  parseStoredIngredientUnits,
  parseStoredTargetDimensions,
  parseStoredTargetUnits,
  type IngredientUnitDoc,
  type TargetDimension,
  type TargetUnit,
} from '@/core/units';
import { parseStoredLanguageRegistryDocs, parseStoredTranslationDocs } from '@/core/i18n';
import type { Versioned } from '@/core/sync';
import { createMemoryCollectionCache } from '@/infrastructure/memory/memoryCollectionCache';
import { createMemorySharedCollection } from '@/infrastructure/memory/memorySharedCollection';
import { SyncedCollectionStore } from '../sync/SyncedCollectionStore';
import { I18nStore, type TranslationCollections } from '../i18n/I18nStore';
import { UnitRegistryStore } from './UnitRegistryStore';

const settle = () => new Promise((r) => setTimeout(r, 0));

const MASS_DIM: TargetDimension = { id: 'DIM_1', code: 'MASS', base_unit_id: 'UNT_GRAM', is_active: true };
const targetUnit = (patch: Partial<TargetUnit>): TargetUnit => ({
  id: 'UNT_1',
  code: 'TABLESPOON',
  is_active: true,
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
  const units = synced(shared.units.source, parseStoredTargetUnits);
  const dimensions = synced(shared.dimensions.source, parseStoredTargetDimensions);
  const ingredientUnits = synced(shared.ingredientUnits.source, parseStoredIngredientUnits);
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
  return {
    store,
    shared,
    unitTranslations,
    putUnit: (u: TargetUnit) => shared.units.writer.put(u as unknown as Versioned),
    putName: (unitId: string, language: string, name: string) =>
      unitTranslations.writer.put(nameRow(unitId, language, name) as unknown as Versioned),
  };
}

const nameRow = (unitId: string, language: string, name: string) => ({
  id: `TRA_${unitId}-${language}`,
  entity_id: unitId,
  language,
  name,
  revision: 1,
});

describe('registryLookup — target-first resolution (chef arbitrage 29/11, UNT_ ids)', () => {
  it('resolves a written form to the TARGET technical id, never to a seed twin', async () => {
    const { store, unitTranslations, putUnit } = setup();
    await putUnit({ id: 'UNT_SPOON', code: 'TABLESPOON', is_active: true });
    unitTranslations.writer.put(nameRow('UNT_SPOON', 'fr', 'c.à.s') as unknown as Versioned);
    await settle();
    store.refreshAll?.();
    const lookup = store.registryLookup();
    // The seed derives a 'c-a-s' record too; the target MUST win the token.
    const byToken = lookup.byToken('c.à.s');
    expect(byToken?.id).toBe('UNT_SPOON');
    expect(byToken?.factorToBase).toBeUndefined(); // the target record (no factor), not the seed twin
    expect(lookup.byToken('TABLESPOON')?.id).toBe('UNT_SPOON'); // the functional code resolves too
  });

  it('the derived seed only serves the units the target registry does not carry', async () => {
    const { store, unitTranslations, putUnit } = setup();
    await putUnit({ id: 'UNT_G', code: 'GRAM', is_active: true });
    unitTranslations.writer.put(nameRow('UNT_G', 'fr', 'g') as unknown as Versioned);
    await settle();
    const lookup = store.registryLookup();
    expect(lookup.byToken('g')?.id).toBe('UNT_G'); // target wins the token
    expect(lookup.byId('g')).toBeNull(); // no seed twin record behind a covered unit
    // A built-in the target registry does NOT carry stays resolvable (cold start):
    expect(lookup.byToken('pièce')?.id).toBe('piece'); // seed 'piece' — the target has no PIECE here
  });
});

describe('UnitRegistryStore — strict target-form reading (chef switch 27/11)', () => {
  it('reads the names through the global i18n engine only — no legacy-field fallback', async () => {
    const { store, putUnit, unitTranslations } = setup();
    expect(store.unitName('UNT_1', 'fr')).toBe('UNT_1'); // registry empty: verbatim, never invented
    await putUnit(targetUnit({}));
    await unitTranslations.writer.put(nameRow('UNT_1', 'fr', 'Cuillère à soupe') as unknown as Versioned);
    await settle();
    expect(store.unitName('UNT_1', 'fr')).toBe('Cuillère à soupe');
    expect(store.unitDescription('UNT_1', 'fr')).toBe(''); // no row: bare unit, no default text
  });

  it('matches a unit by id, code, symbol or any localized name', async () => {
    const { store, putUnit, unitTranslations } = setup();
    await putUnit(targetUnit({ code: 'TABLESPOON', symbol: 'c.s' }));
    await unitTranslations.writer.put(nameRow('UNT_1', 'fr', 'Cuillère à soupe') as unknown as Versioned);
    await settle();
    expect(store.unitOf('unt_1')?.code).toBe('TABLESPOON'); // id, ignoring case
    expect(store.unitOf('tablespoon')?.id).toBe('UNT_1'); // code
    expect(store.unitOf('C.S')?.id).toBe('UNT_1'); // symbol
    expect(store.unitOf('cuillère à soupe')?.id).toBe('UNT_1'); // localized name
    expect(store.unitOf('kg')).toBeUndefined(); // unknown: never invented
  });

  it('follows the collections live and forgets a removed unit', async () => {
    const { store, shared, putUnit, unitTranslations } = setup();
    await putUnit(targetUnit({ id: 'UNT_2', code: 'KILOGRAM' }));
    await unitTranslations.writer.put(nameRow('UNT_2', 'fr', 'Kilogramme') as unknown as Versioned);
    await settle();
    expect(store.unitName('UNT_2', 'fr')).toBe('Kilogramme');
    await shared.units.writer.remove('UNT_2');
    await settle();
    expect(store.unitName('UNT_2', 'fr')).toBe('UNT_2');
  });

  it('derives the kind from the dimension code and offers the localized options', async () => {
    const { store, shared, putUnit, unitTranslations } = setup();
    await shared.dimensions.writer.put(MASS_DIM as unknown as Versioned);
    await putUnit(targetUnit({ id: 'UNT_G', code: 'GRAM', dimension_id: 'DIM_1', base_factor: 1 }));
    await putUnit(targetUnit({ id: 'UNT_2', code: 'PIECE' })); // no dimension → count
    await unitTranslations.writer.put(nameRow('UNT_G', 'fr', 'Gramme') as unknown as Versioned);
    await settle();
    const options = store.unitOptions('fr');
    expect(options.find((o) => o.label === 'Gramme')).toEqual({ label: 'Gramme', kind: 'mass' });
    expect(options.find((o) => o.label === 'UNT_2')).toEqual({ label: 'UNT_2', kind: 'count' }); // no row: the code stands
  });

  it('offers the common built-in units while the registry is empty', async () => {
    const { store } = setup();
    expect(store.unitOptions('fr')[0]).toEqual({ label: 'g', kind: 'mass' });
  });

  it('builds the live registry lookup: the seed first, a live definition wins', async () => {
    const { store, shared, putUnit } = setup();
    // Seed baseline: kg → g ×1000 (memoized until the collection changes):
    expect(store.registryLookup().standardFactor('kg', 'g')).toEqual({ factor: 1000 });
    // A live target definition carries the runtime dimension and factor:
    await shared.dimensions.writer.put(MASS_DIM as unknown as Versioned);
    await putUnit(targetUnit({ id: 'UNT_KG', code: 'KILOGRAM', dimension_id: 'DIM_1', base_factor: 999 }));
    await settle();
    expect(store.registryLookup().standardFactor('UNT_KG', 'g')).toEqual({ factor: 999 });
  });

  it('the registry lookup resolves the LOCALIZED names as written forms (audit D m5)', async () => {
    const { store, putUnit, putName } = setup();
    await putUnit(targetUnit({ id: 'UNT_1', code: 'KILOGRAM' }));
    await putName('UNT_1', 'fr', 'Kilogramme');
    await settle();
    // The written form the app displays (an editor draft, a stock entry) validates:
    expect(store.registryLookup().byToken('Kilogramme')?.id).toBe('UNT_1');
    expect(store.registryLookup().byToken('kilogramme')?.id).toBe('UNT_1');
    // An unknown written form resolves to nothing (never invented):
    expect(store.registryLookup().byToken('livre')).toBeNull();
  });

  it('unitName resolves the stored name by id and code; nothing is invented (C contract)', async () => {
    const { store, putUnit, putName } = setup();
    await putUnit(targetUnit({ id: 'UNT_1', code: 'KILOGRAM' }));
    await putName('UNT_1', 'fr', 'Kilogramme');
    await settle();
    expect(store.unitName('UNT_1', 'fr')).toBe('Kilogramme');
    expect(store.unitName('KILOGRAM', 'fr')).toBe('Kilogramme'); // by code too
    expect(store.unitName('UNT_missing', 'fr')).toBe('UNT_missing'); // unresolved → verbatim, never invented
    // A known unit WITHOUT a stored name echoes the value verbatim (never invented):
    await putUnit(targetUnit({ id: 'UNT_2', code: 'PIECE' }));
    await settle();
    expect(store.unitName('UNT_2', 'fr')).toBe('UNT_2');
  });

  it('a legacy-form document is INVISIBLE (no silent fallback, no dual read)', async () => {
    const { store, putUnit } = setup();
    // A pre-migration document (legacy shape) is rejected by the strict target parse:
    await putUnit({ id: 'kg', label: 'kg', kind: 'mass' } as unknown as TargetUnit);
    await settle();
    expect(store.getState().units).toEqual([]);
    expect(store.unitName('kg', 'fr')).toBe('kg');
  });

  it('exposes the loading state of every source (no partial mixing)', async () => {
    const { store } = setup();
    for (let i = 0; i < 5; i++) await settle(); // every source and the i18n engine answered
    expect(store.getState().loaded).toBe(true);
    expect(store.getState().synced).toBe(true); // never stuck half-loaded
  });

  it('reads the per-ingredient unit configurations of one ingredient', async () => {
    const { store, shared } = setup();
    const line = (id: string, ingredientId: string): IngredientUnitDoc =>
      ({ id, ingredient_id: ingredientId, unit_id: 'UNT_KG', revision: 1 }) as unknown as IngredientUnitDoc;
    await shared.ingredientUnits.writer.put(line('IUN_1', 'ing1') as unknown as Versioned);
    await shared.ingredientUnits.writer.put(line('IUN_2', 'ing2') as unknown as Versioned);
    await settle();
    expect(store.ingredientUnitsOf('ing1')).toHaveLength(1);
    expect(store.ingredientUnitsOf('ing2')).toHaveLength(1);
  });
});
