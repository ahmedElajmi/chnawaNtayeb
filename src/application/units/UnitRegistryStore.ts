import {
  BUILTIN_UNIT_OPTIONS,
  createMemoryRegistry,
  deriveUnitRegistrySeed,
  registryRecordOf,
  unitLookupKey,
  unitOptionsFromInfos,
  type IngredientUnitDoc,
  type RegistryUnitLookup,
  type TargetDimension,
  type TargetUnit,
  type UnitInfo,
  type UnitKind,
  targetUnitRuntime,
} from '@/core/units';
import type { Language } from '@/core/shared';
import type { SyncedCollectionStore } from '@/application/sync/SyncedCollectionStore';
import type { I18nStore } from '@/application/i18n/I18nStore';
import { Store } from '@/application/store';

/**
 * Dedicated application store of the central unit registry (chef arbitrage 26/11,
 * Option A): composes `units`, `unit_dimensions`, `ingredient_units` and the global i18n
 * engine into ONE place — the screens never resolve the unit names themselves.
 *
 * STRICT reading switch (chef decision 27/11, after the validated M4 migration of the
 * space): the units and dimensions documents are read in the TARGET form only
 * (`TargetUnit` / `TargetDimension`); a legacy document is invisible until its space is
 * migrated (no silent fallback, no permanent dual read — the legacy fields of a
 * pre-migration document are readable until the switch of ITS space, per space).
 *
 * Exposed, directly consumable by the components:
 * - the unit list, the dimensions and the per-ingredient configurations (live);
 * - the NAME and the DESCRIPTION of a unit, resolved through the global i18n engine
 *   (shared fallback chain `derja_ar → ar → derja → fr`); a value matching nothing is
 *   shown verbatim (never invented) — no legacy-field fallback;
 * - the options offered while a quantity is typed (localized names of the active units,
 *   or the built-in units while the registry is empty);
 * - the live `RegistryUnitLookup` of the conversion service (CT-A3): seed merged with
 *   the live target definitions (the seed part is derived once, nothing persisted);
 * - the loading state of every source (one flag, no partial mixing).
 */

export interface UnitRegistryState {
  /** The unit documents in the target form, live (backoffice-managed registry). */
  units: TargetUnit[];
  /** The registry dimensions in the target form (mass, volume). */
  dimensions: TargetDimension[];
  /** The per-ingredient unit configurations (CT-A1). */
  ingredientUnits: IngredientUnitDoc[];
  /** True once every source collection has been read from the device cache. */
  loaded: boolean;
  /** True once every source collection has answered from the database. */
  synced: boolean;
}

export interface UnitRegistryDeps {
  units: SyncedCollectionStore<TargetUnit>;
  dimensions: SyncedCollectionStore<TargetDimension>;
  ingredientUnits: SyncedCollectionStore<IngredientUnitDoc>;
  /** The global i18n engine (unit names and descriptions by entity id). */
  i18n: I18nStore;
}

export class UnitRegistryStore extends Store<UnitRegistryState> {
  private lookupCache: RegistryUnitLookup | null = null;
  private runtimeCache: UnitInfo[] | null = null;

  constructor(private readonly deps: UnitRegistryDeps) {
    super(UnitRegistryStore.combine(deps));
    for (const source of [deps.units, deps.dimensions, deps.ingredientUnits])
      source.subscribe(() => {
        this.lookupCache = null;
        this.runtimeCache = null;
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

  /** The dimension document of one physical dimension id. */
  dimensionOf(dimension: string): TargetDimension | undefined {
    return this.getState().dimensions.find((d) => d.id === dimension);
  }

  /** Runtime reading views of the active units (memoized; invalidated by the collection
   *  subscription): kind and factor from the target form, names left to the i18n engine
   *  (never a legacy field). */
  runtimeViews(): UnitInfo[] {
    if (!this.runtimeCache) {
      const { units, dimensions } = this.getState();
      this.runtimeCache = units
        .filter((u) => u.is_active !== false)
        .map((u) =>
          targetUnitRuntime(
            u,
            dimensions.find((d) => d.id === u.dimension_id)
          )
        );
    }
    return this.runtimeCache;
  }

  /** The unit matching an id, a code, a symbol, or any of its localized names (the names
   *  come from the global i18n engine — the written forms resolve everywhere). */
  unitOf(unit: string): TargetUnit | undefined {
    const key = unitLookupKey(unit);
    const { units } = this.getState();
    const direct = units.find(
      (u) =>
        unitLookupKey(u.id) === key ||
        unitLookupKey(u.code) === key ||
        (u.symbol !== undefined && u.symbol !== null && unitLookupKey(u.symbol) === key)
    );
    if (direct) return direct;
    return units.find((u) => {
      const languages = ['fr', 'derja', 'ar', 'derja_ar'] as const;
      return languages.some((language) => unitLookupKey(this.deps.i18n.textsOf('unit', u.id, language).name) === key);
    });
  }

  /**
   * The NAME of a unit, resolved through the global i18n engine (shared fallback chain).
   * A value matching nothing is shown verbatim (never invented) — no legacy fallback.
   */
  unitName(unit: string, language: Language): string {
    const info = this.unitOf(unit);
    if (!info) return unit;
    return this.deps.i18n.textsOf('unit', info.id, language).name || unit;
  }

  /** The RESOLVED display name of a unit value (id, code, symbol or any written form), or
   *  undefined when nothing resolves or no name is stored yet — the caller keeps its own
   *  fallback (audit D m5: one place resolves what the editors display). */
  resolveName(unit: string, language: Language): string | undefined {
    const info = this.unitOf(unit);
    if (!info) return undefined;
    return this.deps.i18n.textsOf('unit', info.id, language).name || undefined;
  }

  /**
   * The DESCRIPTION configured for a unit ('' when none — the front office shows the bare
   * unit, no default text exists in the code), resolved through the global i18n engine —
   * no legacy-field fallback.
   */
  unitDescription(unit: string, language: Language): string {
    const info = this.unitOf(unit);
    if (!info) return '';
    return this.deps.i18n.textsOf('unit', info.id, language).description || '';
  }

  /** The labels offered while a quantity is typed, with their kind: the localized names of
   *  the active units (i18n), or the common built-in units while the registry is empty. */
  unitOptions(language: Language): Array<{ label: string; kind: UnitKind }> {
    const views = this.runtimeViews().map((view) => ({
      ...view,
      label: this.deps.i18n.textsOf('unit', view.id, language).name || view.id,
    }));
    const options = unitOptionsFromInfos(views);
    return options.length ? options : BUILTIN_UNIT_OPTIONS;
  }

  /** The description of a unit matched by id, code, symbol or name, ignoring case and spacing. */
  descriptionOf(unit: string, language: Language): string | undefined {
    const description = this.unitDescription(unit, language);
    return description || undefined;
  }

  /**
   * The live `RegistryUnitLookup` of the conversion service (CT-A3): the seed (the code's
   * own tables, derived once) merged with the live target registry — a live definition
   * wins (the super admin may have refined a factor). Memoized until the collection
   * changes.
   */
  registryLookup(): RegistryUnitLookup {
    if (!this.lookupCache) {
      const seed = deriveUnitRegistrySeed();
      const records = new Map<string, ReturnType<typeof registryRecordOf>>();
      for (const record of [...seed.units.map((entry) => entry.record), ...this.runtimeViews().map(registryRecordOf)])
        records.set(record.id, record);
      // The localized NAMES are runtime tokens too (audit D m5 — nothing stored, the same
      // rule as id/code/symbol): every language's name of every live unit resolves, so the
      // written form the app displays (an editor draft, a stock entry) validates against
      // the registry the visitors actually see.
      const aliases = [...seed.aliases];
      for (const unit of this.getState().units)
        for (const language of ['fr', 'derja', 'ar', 'derja_ar'] as const) {
          const name = this.deps.i18n.textsOf('unit', unit.id, language).name;
          if (name) aliases.push({ alias: name, unitId: unit.id });
        }
      this.lookupCache = createMemoryRegistry([...records.values()], aliases);
    }
    return this.lookupCache;
  }

  /** The per-ingredient unit configurations of ONE ingredient (CT-A1 reading). */
  ingredientUnitsOf(ingredientId: string): IngredientUnitDoc[] {
    return this.getState().ingredientUnits.filter((row) => row.ingredient_id === ingredientId && row.deleted !== true);
  }
}
