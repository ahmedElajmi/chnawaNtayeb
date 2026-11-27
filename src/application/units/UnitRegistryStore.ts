import {
  BUILTIN_UNIT_OPTIONS,
  registryRecordOf,
  unitLookupKey,
  unitOptionsFromInfos,
  type IngredientUnitDoc,
  type RegistryUnitLookup,
  type UnitDimension,
  type UnitDimensionDoc,
  type UnitInfo,
  type UnitKind,
} from '@/core/units';
import { pickLocalized, localizedField, type Language } from '@/core/shared';
import { deriveUnitRegistrySeed, createMemoryRegistry } from '@/core/units';
import type { SyncedCollectionStore } from '@/application/sync/SyncedCollectionStore';
import type { I18nStore } from '@/application/i18n/I18nStore';
import { Store } from '@/application/store';

/**
 * Dedicated application store of the central unit registry (chef arbitrage 26/11,
 * Option A): composes `units`, `unit_dimensions`, `ingredient_units` and the global i18n
 * engine into ONE place — the screens never resolve the unit names themselves.
 *
 * Exposed, directly consumable by the components:
 * - the unit list, the dimensions and the per-ingredient configurations (live);
 * - the NAME and the DESCRIPTION of a unit, resolved through the global i18n engine
 *   (shared fallback chain `derja_ar → ar → derja → fr`); until a space is migrated to
 *   the target model, the persisted legacy fields of the document ARE the pre-migration
 *   data (the strict switch removes their reading — chef decision: strict switch after
 *   migration, never a dual read);
 * - the options offered while a quantity is typed (registry, or the built-in units while
 *   the registry is empty);
 * - the live `RegistryUnitLookup` of the conversion service (CT-A3): seed merged with
 *   the live definitions (the seed part is derived once, nothing persisted);
 * - the loading state of every source (one flag, no partial mixing).
 */

export interface UnitRegistryState {
  /** The unit documents, live (backoffice-managed registry). */
  units: UnitInfo[];
  /** The registry dimensions (mass, volume). */
  dimensions: UnitDimensionDoc[];
  /** The per-ingredient unit configurations (CT-A1). */
  ingredientUnits: IngredientUnitDoc[];
  /** True once every source collection has been read from the device cache. */
  loaded: boolean;
  /** True once every source collection has answered from the database. */
  synced: boolean;
}

export interface UnitRegistryDeps {
  units: SyncedCollectionStore<UnitInfo>;
  dimensions: SyncedCollectionStore<UnitDimensionDoc>;
  ingredientUnits: SyncedCollectionStore<IngredientUnitDoc>;
  /** The global i18n engine (unit names and descriptions by entity id). */
  i18n: I18nStore;
}

export class UnitRegistryStore extends Store<UnitRegistryState> {
  private lookupCache: RegistryUnitLookup | null = null;

  constructor(private readonly deps: UnitRegistryDeps) {
    super(UnitRegistryStore.combine(deps));
    for (const source of [deps.units, deps.dimensions, deps.ingredientUnits])
      source.subscribe(() => {
        this.lookupCache = null;
        this.setState(UnitRegistryStore.combine(deps));
      });
  }

  private static combine(deps: UnitRegistryDeps): UnitRegistryState {
    const u = deps.units.getState();
    const d = deps.dimensions.getState();
    const i = deps.ingredientUnits.getState();
    return {
      units: u.items,
      dimensions: d.items,
      ingredientUnits: i.items,
      loaded: u.loaded && d.loaded && i.loaded,
      synced: u.synced && d.synced && i.synced,
    };
  }

  /** Follows every source collection AND the global i18n engine (the registry cannot
   *  resolve names without it). Returns the function that stops them all; starting an
   *  already-started source is a no-op (App may also start i18n directly). */
  start(): () => void {
    const stops = [
      this.deps.units.start(),
      this.deps.dimensions.start(),
      this.deps.ingredientUnits.start(),
      this.deps.i18n.start(),
    ];
    return () => stops.forEach((stop) => stop());
  }

  /** Re-reads the whole registry from the database. */
  refreshAll(): void {
    this.deps.units.refreshAll();
    this.deps.dimensions.refreshAll();
    this.deps.ingredientUnits.refreshAll();
  }

  /** The unit document matching an id OR a written label (lookup key). */
  unitOf(unit: string): UnitInfo | undefined {
    const key = unitLookupKey(unit);
    return this.getState().units.find((u) => u.id === unit || unitLookupKey(u.label) === key);
  }

  /**
   * The NAME of a unit, resolved through the global i18n engine (shared fallback chain);
   * until the space is migrated, the document's persisted label stands when no row exists.
   * A value matching nothing is shown verbatim (never invented).
   */
  unitName(unit: string, language: Language): string {
    const info = this.unitOf(unit);
    if (!info) return unit;
    const localized = this.deps.i18n.textsOf('unit', info.id, language).name;
    return localized || info.label || unit;
  }

  /**
   * The DESCRIPTION configured for a unit ('' when none — the front office shows the bare
   * unit, no default text exists in the code), resolved through the global i18n engine;
   * the document's persisted fields stand until the space is migrated (pre-migration data).
   */
  unitDescription(unit: string, language: Language): string {
    const info = this.unitOf(unit);
    if (!info) return '';
    const localized = this.deps.i18n.textsOf('unit', info.id, language).description;
    if (localized) return localized;
    return pickLocalized(language, localizedField(info, 'description')) || '';
  }

  /** The labels offered while a quantity is typed, with their kind: the registry managed
   *  in the backoffice, or the common built-in units while the registry is still empty. */
  unitOptions(): Array<{ label: string; kind: UnitKind }> {
    const { units } = this.getState();
    return units.length ? unitOptionsFromInfos(units) : BUILTIN_UNIT_OPTIONS;
  }

  /** The description of a unit matched by label or id, ignoring case and spacing. */
  descriptionOf(unit: string, language: Language): string | undefined {
    const description = this.unitDescription(unit, language);
    return description || undefined;
  }

  /**
   * The live `RegistryUnitLookup` of the conversion service (CT-A3): the seed (the code's
   * own tables, derived once) merged with the live registry — a live definition wins (the
   * super admin may have refined a factor). Memoized until the collection changes.
   */
  registryLookup(): RegistryUnitLookup {
    if (!this.lookupCache) {
      const seed = deriveUnitRegistrySeed();
      const records = new Map<string, ReturnType<typeof registryRecordOf>>();
      for (const record of [...seed.units.map((entry) => entry.record), ...this.getState().units.map(registryRecordOf)])
        records.set(record.id, record);
      this.lookupCache = createMemoryRegistry([...records.values()], seed.aliases);
    }
    return this.lookupCache;
  }

  /** The dimension document of one physical dimension id ('mass', 'volume'). */
  dimensionOf(dimension: UnitDimension): UnitDimensionDoc | undefined {
    return this.getState().dimensions.find((d) => d.id === dimension);
  }

  /** The label of a dimension in the requested language (document fields, pre-migration). */
  dimensionLabel(dimension: UnitDimension, language: Language): string {
    const doc = this.dimensionOf(dimension);
    if (!doc) return '';
    return pickLocalized(language, localizedField(doc, 'label')) || '';
  }

  /** The per-ingredient unit configurations of ONE ingredient (CT-A1 reading). */
  ingredientUnitsOf(ingredientId: string): IngredientUnitDoc[] {
    return this.getState().ingredientUnits.filter((row) => row.ingredient_id === ingredientId && row.deleted !== true);
  }
}
