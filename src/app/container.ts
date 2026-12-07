import {
  CatalogAdmin,
  CatalogSearch,
  CatalogStore,
  CategoryStore,
  KitchenStore,
  MatchingScenariosStore,
  MatchingSettingsStore,
  BackofficeSessionStore,
  RecipeDrafts,
  ReviewBoard,
  ReviewSettingsStore,
  TeamStore,
  SyncedCollectionStore,
} from '@/application';
import { AccountDirectoryStore, AccountProfileStore, CountriesStore, KitchenSync } from '@/application';
import { ADMIN_ROLE_ID, DEFAULT_ROLES, parseWorkCopies, type RoleDefinition, type WorkCopy } from '@/core/review';
import {
  initialIngredients,
  parseStoredIngredients,
  parseStoredRecipes,
  type Ingredient,
  type Recipe,
} from '@/core/catalog';
import { createId } from '@/core/shared';
import { BUILT_IN_CATEGORIES, parseStoredCategories, type CategoryKind, type ContentCategory } from '@/core/categories';
import { type TargetUnit } from '@/core/units';
import {
  parseStoredLanguageRegistryDocs,
  parseStoredTranslationDocs,
  type LanguageRegistryDoc,
  type LocalizableEntity,
  type TranslationDoc,
} from '@/core/i18n';
import { I18nStore, type TranslationCollections } from '@/application/i18n/I18nStore';
import { UnitRegistryStore } from '@/application/units/UnitRegistryStore';
import {
  parseStoredIngredientUnits,
  parseStoredTargetDimensions,
  parseStoredTargetUnits,
  type IngredientUnitDoc,
  type TargetDimension,
} from '@/core/units';
import type { Versioned } from '@/core/sync';
import { initialCountries, parseStoredCountries, type CountryRecord } from '@/core/accounts';
import { localMatchingSettingsCache } from '@/infrastructure/local/localMatchingSettingsCache';
import { localPreferences } from '@/infrastructure/local/localPreferences';
import { createLocalKitchenRepository } from '@/infrastructure/local/localRepositories';
import { kitchenSyncHttpGateway } from '@/infrastructure/http/kitchenSyncHttpGateway';
import { groceryHistoryHttpGateway } from '@/infrastructure/http/groceryHistoryHttpGateway';
import { readUserSession } from '@/infrastructure/http/userSession';
import { localRecipeDrafts } from '@/infrastructure/local/localRecipeDrafts';
import { storage } from '@/infrastructure/local/storage';
import {
  createIndexedDbCollectionCache,
  type CollectionName,
} from '@/infrastructure/indexeddb/indexedDbCollectionCache';
import { createHttpSharedCollection } from '@/infrastructure/http/sharedCollectionHttp';
import { matchingScenariosHttp, teamHttp } from '@/infrastructure/http/scenariosAndTeamHttp';
import { matchingSettingsHttp, reviewSettingsHttp } from '@/infrastructure/http/settingsRepositories';
import { themesHttp } from '@/infrastructure/http/themesHttp';
import { createHttpReviewWorkspace } from '@/infrastructure/http/reviewWorkspaceHttp';
import { accountDirectoryHttp } from '@/infrastructure/http/accountDirectoryHttp';
import { DataPoller, dataPoller } from '@/infrastructure/http/dataPoller';
import { createBrowserHostLifecycle } from '@/infrastructure/host/browserHostLifecycle';
import { fetchPollingInterval } from '@/infrastructure/http/dataApi';
import { pollingSettingsGateway } from '@/infrastructure/http/pollingSettingsGateway';
import { accountHttpGateway } from '@/infrastructure/http/accountHttpGateway';
import { accountProfileHttpGateway } from '@/infrastructure/http/accountProfileHttpGateway';
import { backofficeSessionHttpGateway } from '@/infrastructure/http/backofficeSessionHttpGateway';
import { passwordPolicyGateway } from '@/infrastructure/http/passwordPolicyGateway';
import { userAuthHttpGateway } from '@/infrastructure/http/userAuthHttpGateway';
import { visionHttpGateway } from '@/infrastructure/http/visionHttpGateway';
import { createMiniSearchEngine } from '@/infrastructure/minisearch/miniSearchEngine';
import { stepUpHttp } from '@/infrastructure/http/stepUpHttp';

/** Rights of an account that is neither the super-admin nor a member of the team. */
const NO_RIGHTS: RoleDefinition = { id: 'none', label: {}, permissions: [] };

/** A device copy older than this is read again in full (deletion markers may have been purged). */
const FULL_REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const legacyCatalog = (kind: 'recipes' | 'ingredients') => ({
  read: () => storage.readLegacyCatalog(kind),
  forget: () => storage.forgetLegacyCatalog(kind),
});

/**
 * Composition root: the only place that knows which adapter implements which port.
 * To change backend (e.g. leave Firestore), write new adapters and swap them here.
 */
export function createContainer() {
  const now = () => Date.now();
  // Every collection through our server: the poller batches all the follow-ups into one
  // request per minute (watermark fast-path) and refreshes right after a write or a focus.
  // The interval itself is configured in the backoffice and served by the server.
  DataPoller.installLifecycle(dataPoller);
  void fetchPollingInterval().then((seconds) => {
    if (seconds) dataPoller.setIntervalMs(seconds * 1000);
  });
  const recipesCloud = createHttpSharedCollection<Recipe>('recipes');
  const ingredientsCloud = createHttpSharedCollection<Ingredient>('ingredients');
  // STRICT target-form reading switch (chef decision 27/11, after the validated M4
  // migration of the space): the units and dimensions documents are parsed in the target
  // form only — a legacy document is invisible until its space is migrated (no silent
  // fallback, no permanent dual read).
  const unitsCloud = createHttpSharedCollection<TargetUnit>('units');
  const unitDimensionsCloud = createHttpSharedCollection<TargetDimension>('unit_dimensions');
  const ingredientUnitsCloud = createHttpSharedCollection<IngredientUnitDoc>('ingredient_units');
  const countriesCloud = createHttpSharedCollection<CountryRecord>('countries');
  const recipes = new SyncedCollectionStore<Recipe>({
    source: recipesCloud.source,
    cache: createIndexedDbCollectionCache<Recipe>('recipes', { legacy: legacyCatalog('recipes') }),
    read: parseStoredRecipes,
    // Only validated recipes are public: nothing is shown before the database answers
    builtIn: () => [],
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  const ingredients = new SyncedCollectionStore<Ingredient>({
    source: ingredientsCloud.source,
    cache: createIndexedDbCollectionCache<Ingredient>('ingredients', { legacy: legacyCatalog('ingredients') }),
    read: parseStoredIngredients,
    builtIn: () => initialIngredients,
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  // Unit registry: public, followed like the catalog; edited by an account allowed to publish
  const units = new SyncedCollectionStore<TargetUnit>({
    source: unitsCloud.source,
    cache: createIndexedDbCollectionCache<TargetUnit>('units'),
    read: parseStoredTargetUnits,
    builtIn: () => [],
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  const catalog = new CatalogStore(recipes, ingredients, units);

  // Central unit registry (lot F2-L2-a): dimensions and per-ingredient unit
  // configurations — public, followed like the catalog, edited by a publisher account;
  // read by the conversion service (CT-A3) and the availability analysis (F2-L2-d).
  // The persisted alias collection is REMOVED (chef framework 26/11): the written forms
  // resolve at runtime through id, code, symbol and the localized names — nothing stored.
  const unitDimensions = new SyncedCollectionStore<TargetDimension>({
    source: unitDimensionsCloud.source,
    cache: createIndexedDbCollectionCache<TargetDimension>('unit_dimensions'),
    read: parseStoredTargetDimensions,
    builtIn: () => [],
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  const ingredientUnits = new SyncedCollectionStore<IngredientUnitDoc>({
    source: ingredientUnitsCloud.source,
    cache: createIndexedDbCollectionCache<IngredientUnitDoc>('ingredient_units'),
    read: parseStoredIngredientUnits,
    builtIn: () => [],
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });

  // Global i18n (lot i18n-dynamique, chef decision 26/11): the languages registry and ONE
  // translation collection per localizable entity, followed live like the catalog. The
  // screens resolve the texts through the I18nStore — the embedded fields disappear once
  // the sweep is verified. Empty collections until the migration sweep has run.
  const languagesCloud = createHttpSharedCollection<LanguageRegistryDoc>('languages');
  const languages = new SyncedCollectionStore<LanguageRegistryDoc>({
    source: languagesCloud.source,
    cache: createIndexedDbCollectionCache<LanguageRegistryDoc>('languages'),
    read: parseStoredLanguageRegistryDocs,
    builtIn: () => [],
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  // Physical collection names (server registry / SQL tables), distinct from the entity keys:
  const TRANSLATION_COLLECTION_NAMES: Record<LocalizableEntity, CollectionName> = {
    recipe: 'recipe_translations',
    recipeStep: 'recipe_step_translations',
    ingredient: 'ingredient_translations',
    category: 'category_translations',
    unit: 'unit_translations',
    region: 'region_translations',
  };
  const unitTranslationsCloud = createHttpSharedCollection<Versioned>('unit_translations');
  const translationCollection = <E extends LocalizableEntity>(entity: E): SyncedCollectionStore<TranslationDoc<E>> => {
    const cloud =
      entity === 'unit'
        ? unitTranslationsCloud
        : createHttpSharedCollection<TranslationDoc<E>>(TRANSLATION_COLLECTION_NAMES[entity]);
    return new SyncedCollectionStore<TranslationDoc<E>>({
      source: cloud.source,
      cache: createIndexedDbCollectionCache<TranslationDoc<E>>(TRANSLATION_COLLECTION_NAMES[entity]),
      read: parseStoredTranslationDocs(entity),
      builtIn: () => [],
      now,
      fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
    });
  };
  const translations: TranslationCollections = {
    recipe: translationCollection('recipe'),
    recipeStep: translationCollection('recipeStep'),
    ingredient: translationCollection('ingredient'),
    category: translationCollection('category'),
    unit: translationCollection('unit'),
    region: translationCollection('region'),
  };
  const i18n = new I18nStore({ languages, translations });

  // Dedicated unit-registry store (chef arbitrage 26/11, Option A): the ONE place that
  // composes the registry collections and the global i18n engine — the screens never
  // resolve the unit names themselves.
  const unitRegistry = new UnitRegistryStore({ units, dimensions: unitDimensions, ingredientUnits, i18n });

  // Validation workflow: private workspaces (admin only, started from the backoffice)
  const recipesWorkspace = createHttpReviewWorkspace<'recipe'>('recipes');
  const ingredientsWorkspace = createHttpReviewWorkspace<'ingredient'>('ingredients');
  const backofficeSession = new BackofficeSessionStore(backofficeSessionHttpGateway, () => catalogAdmin.seedIfEmpty());
  const reviewSettings = new ReviewSettingsStore(reviewSettingsHttp);
  const team = new TeamStore(teamHttp, { now, roles: () => reviewSettings.getState().settings.roles });
  const adminRole = DEFAULT_ROLES.find((r) => r.id === ADMIN_ROLE_ID)!;
  const review = new ReviewBoard({
    settings: reviewSettings,
    catalog,
    recipes: {
      workspace: new SyncedCollectionStore<WorkCopy<'recipe'>>({
        source: recipesWorkspace.source,
        cache: createIndexedDbCollectionCache<WorkCopy<'recipe'>>('recipes_workspace'),
        read: parseWorkCopies('recipe'),
        builtIn: () => [],
        now,
        fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
      }),
      writer: recipesWorkspace.writer,
    },
    ingredients: {
      workspace: new SyncedCollectionStore<WorkCopy<'ingredient'>>({
        source: ingredientsWorkspace.source,
        cache: createIndexedDbCollectionCache<WorkCopy<'ingredient'>>('ingredients_workspace'),
        read: parseWorkCopies('ingredient'),
        builtIn: () => [],
        now,
        fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
      }),
      writer: ingredientsWorkspace.writer,
    },
    // The super-admin session is the admin; a team member acts with the role given by the admin
    actor: () => {
      if (backofficeSession.getState().status === 'signed-in') return { id: 'superAdmin', role: adminRole };
      const me = team.getState().me;
      const role = team.myRole();
      return me && role ? { id: me.email || me.uid, role } : { id: 'nobody', role: NO_RIGHTS };
    },
    now,
  });
  // Categories: public, followed like the catalog; edited by an account allowed to publish
  const canPublish = () => review.actor().role.permissions.includes('publish');
  const categoryStore = (
    kind: CategoryKind,
    adapter: { source: typeof recipeCategoriesCloud.source; writer: typeof recipeCategoriesCloud.writer },
    name: 'recipe_categories' | 'ingredient_categories',
    otherCategories: () => readonly ContentCategory[] = () => []
  ) =>
    new CategoryStore(
      new SyncedCollectionStore<ContentCategory>({
        source: adapter.source,
        cache: createIndexedDbCollectionCache<ContentCategory>(name),
        read: parseStoredCategories,
        builtIn: () => [],
        now,
        fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
      }),
      adapter.writer,
      canPublish,
      BUILT_IN_CATEGORIES[kind],
      otherCategories
    );
  // Countries: public, followed like the catalog; enabled/edited by an account allowed to publish
  const countriesCollection = new SyncedCollectionStore<CountryRecord>({
    source: countriesCloud.source,
    cache: createIndexedDbCollectionCache<CountryRecord>('countries'),
    read: parseStoredCountries,
    builtIn: () => initialCountries,
    now,
    fullRefreshAfterMs: FULL_REFRESH_AFTER_MS,
  });
  const countries = new CountriesStore(countriesCollection, countriesCloud.writer, canPublish);
  const accountProfile = new AccountProfileStore(accountProfileHttpGateway, () => countries.getState().countries);
  const accountDirectory = new AccountDirectoryStore(accountDirectoryHttp);

  const recipeCategoriesCloud = createHttpSharedCollection<ContentCategory>('recipe_categories');
  const ingredientCategoriesCloud = createHttpSharedCollection<ContentCategory>('ingredient_categories');
  // The two trees check each other's ids (global uniqueness, audit D m7): lazy getters —
  // each store is built before the other, the reference resolves at save time.
  let otherCategoryStore: { recipe?: CategoryStore; ingredient?: CategoryStore } = {};
  const categories = {
    recipe: categoryStore(
      'recipe',
      recipeCategoriesCloud,
      'recipe_categories',
      () => otherCategoryStore.ingredient?.getState().categories ?? []
    ),
    ingredient: categoryStore(
      'ingredient',
      ingredientCategoriesCloud,
      'ingredient_categories',
      () => otherCategoryStore.recipe?.getState().categories ?? []
    ),
  };
  otherCategoryStore = categories;
  // The kitchen of the signed-in account: one local document per uid ('local' for a device
  // used without an account), synced with the server by KitchenSync — a debounced push
  // after every change, a pull at sign-in, at start-up and when the page becomes visible
  // (at most once a minute). Guests keep their data on this device alone.
  const syncScope = (): string => {
    const session = readUserSession();
    return session && (session.kind === 'client' || session.kind === 'employee') ? session.uid : 'local';
  };
  const localKitchen = createLocalKitchenRepository(syncScope);
  const kitchen = new KitchenStore(localKitchen);
  const kitchenSync = new KitchenSync({
    gateway: kitchenSyncHttpGateway,
    kitchen,
    preferences: localPreferences,
    ledger: localKitchen.ledger,
    owner: () => {
      const scope = syncScope();
      return scope === 'local' ? null : scope;
    },
    now,
    host: createBrowserHostLifecycle(),
  });
  kitchenSync.start();
  // Every sign-in / sign-out (including the restored session at start-up) re-scopes the kitchen
  void userAuthHttpGateway.subscribe(() => kitchenSync.onAccountChanged());
  // The preferences are saved outside the kitchen store: forward their saves to the sync
  const preferences = {
    load: localPreferences.load,
    save: (patch: Parameters<typeof localPreferences.save>[0], at?: number) => {
      localPreferences.save(patch, at);
      kitchenSync.notifyPreferencesChanged();
    },
  };
  const catalogAdmin = new CatalogAdmin(
    catalog,
    recipesCloud.writer,
    ingredientsCloud.writer,
    unitsCloud.writer,
    unitTranslationsCloud.writer,
    ingredientUnitsCloud.writer,
    ingredientUnits,
    kitchen,
    {
      cloudName: 'Serveur',
      newId: createId,
      nowIso: () => new Date().toISOString(),
    }
  );

  return {
    // Stores (state shared by the screens)
    catalog,
    categories,
    // Dedicated unit-registry store (lot F2-L2-a): dimensions and per-ingredient unit
    // configurations, followed like the catalog; consumed by the conversion service (CT-A3)
    // and the availability analysis (F2-L2-d), edited in the backoffice (F2-L2-c).
    unitRegistry,
    // Global i18n: the languages registry + the per-entity translation rows, resolved by
    // the screens through the shared fallback chain (embedded fields leave after the sweep).
    i18n,
    // Text search on the device copy of the catalog (swap the engines here, e.g. for a server one)
    search: new CatalogSearch(catalog, { recipes: createMiniSearchEngine(), ingredients: createMiniSearchEngine() }),
    kitchen,
    kitchenSync,
    backofficeSession,
    team,
    countries,
    accountProfile,
    accountDirectory,
    matchingSettings: new MatchingSettingsStore(matchingSettingsHttp, localMatchingSettingsCache),
    matchingScenarios: new MatchingScenariosStore(matchingScenariosHttp, {
      randomSuffix: () => crypto.randomUUID().slice(0, 6),
      now: () => new Date().toISOString(),
    }),
    // Services (ports used directly by a screen)
    preferences,
    themes: themesHttp,
    stepUpProver: stepUpHttp,
    userAuth: userAuthHttpGateway,
    accountCreation: accountHttpGateway,
    backofficePolicy: passwordPolicyGateway,
    pollingSettings: pollingSettingsGateway,
    groceryHistory: groceryHistoryHttpGateway,
    catalogAdmin,
    // Validation workflow (workspaces, workflows, roles): followed only in the backoffice
    review,
    vision: visionHttpGateway,
    recipeDrafts: new RecipeDrafts(localRecipeDrafts, () => new Date().toISOString()),
  };
}

export type Container = ReturnType<typeof createContainer>;
