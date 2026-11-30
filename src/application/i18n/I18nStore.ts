/**
 * The global i18n store (lot i18n-dynamique): the languages registry and every per-entity
 * translation collection, followed live like the catalog. The screens resolve the texts
 * HERE (one place) instead of reading embedded fields — the embedded fields disappear
 * once the sweep is verified (chef frame: the target architecture DIRECTLY).
 */

import {
  activeLanguages,
  resolveEntityTexts,
  TRANSLATION_FIELDS,
  type LanguageRegistryDoc,
  type LocalizableEntity,
  type TranslationDoc,
} from '@/core/i18n';
import type { Language } from '@/core/shared';
import { Store } from '../store';
import type { SyncedCollectionStore } from '../sync/SyncedCollectionStore';

/** The translation collections, one per localizable entity (generic, not recipe-specific). */
export interface TranslationCollections {
  recipe: SyncedCollectionStore<TranslationDoc<'recipe'>>;
  recipeStep: SyncedCollectionStore<TranslationDoc<'recipeStep'>>;
  ingredient: SyncedCollectionStore<TranslationDoc<'ingredient'>>;
  category: SyncedCollectionStore<TranslationDoc<'category'>>;
  unit: SyncedCollectionStore<TranslationDoc<'unit'>>;
  region: SyncedCollectionStore<TranslationDoc<'region'>>;
}

export interface I18nDeps {
  languages: SyncedCollectionStore<LanguageRegistryDoc>;
  translations: TranslationCollections;
}

export interface I18nState {
  /** The languages the interface may display, in registry order (active only). */
  languages: Language[];
  /** True once the registry has answered (empty registry = the built-in order stands). */
  registrySynced: boolean;
}

/**
 * Resolution of the localized texts: the store holds NO logic of its own — it reads the
 * followed collections and delegates to the core (`resolveTranslationDocTexts`, shared
 * fallback chain). Empty = nothing stored yet (the sweep has not run for this item), the
 * caller decides its fallback (the current embedded fields until the migration phase).
 */
export class I18nStore extends Store<I18nState> {
  /** The live rows of every entity, indexed by entity id (audit D m8): ONE pass per change
   *  replaces the per-call collection filter — a list rendering or a sort no longer scans
   *  the whole translation collection per item. Invalidated by every source change. */
  private rowsIndex: Map<LocalizableEntity, Map<string, TranslationDoc<LocalizableEntity>[]>> = new Map();
  private started = false;

  constructor(private readonly deps: I18nDeps) {
    super({ languages: [], registrySynced: false });
    this.refresh();
  }

  /** Follows the registry and every translation collection. Returns the stop function.
   *  Idempotent (audit D m9): the FIRST caller owns the stop; a second start is a no-op
   *  (App starts the engine directly AND through the unit registry — one subscription). */
  start(): () => void {
    if (this.started) return () => undefined;
    this.started = true;
    const stops = [this.deps.languages.start(), ...Object.values(this.deps.translations).map((s) => s.start())];
    const unsubs = [
      this.deps.languages.subscribe(() => this.refresh()),
      ...Object.values(this.deps.translations).map((store) => store.subscribe(() => this.refresh())),
    ];
    return () => {
      this.started = false;
      unsubs.forEach((u) => u());
      stops.forEach((stop) => stop());
    };
  }

  private refresh(): void {
    const docs = this.deps.languages.getState().items.filter((d) => d.deleted !== true);
    // An EMPTY registry means "nothing configured yet": keep the built-in order until the
    // registry holds rows (never an accidental empty interface).
    this.setState(
      docs.length > 0
        ? { languages: activeLanguages(docs), registrySynced: this.deps.languages.getState().synced }
        : { languages: [], registrySynced: this.deps.languages.getState().synced }
    );
    // The index is rebuilt on EVERY source change (one pass per collection, replacing the
    // per-call filter the consumers used to pay).
    const index = new Map<LocalizableEntity, Map<string, TranslationDoc<LocalizableEntity>[]>>();
    for (const [entity, store] of Object.entries(this.deps.translations) as [
      LocalizableEntity,
      SyncedCollectionStore<TranslationDoc<LocalizableEntity>>,
    ][]) {
      const byId = new Map<string, TranslationDoc<LocalizableEntity>[]>();
      for (const doc of store.getState().items) {
        if (doc.deleted === true) continue;
        const rows = byId.get(doc.entity_id);
        if (rows) rows.push(doc);
        else byId.set(doc.entity_id, [doc]);
      }
      index.set(entity, byId);
    }
    this.rowsIndex = index;
  }

  /** The translation rows of one entity instance (every language, live). */
  rowsOf<E extends LocalizableEntity>(entity: E, entityId: string): TranslationDoc<E>[] {
    return (this.rowsIndex.get(entity)?.get(entityId) ?? []) as TranslationDoc<E>[];
  }

  /** The localized texts of one entity instance in ONE language (shared fallback chain). */
  textsOf<E extends LocalizableEntity>(entity: E, entityId: string, language: Language): Record<string, string> {
    const rows = this.rowsOf(entity, entityId).map((d) => ({
      ...(d as unknown as Record<string, string>),
      entityId: d.entity_id,
      language: d.language,
    }));
    return resolveEntityTexts(rows, TRANSLATION_FIELDS[entity] as readonly string[], language);
  }
}
