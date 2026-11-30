import { backupImportWithinBound, createBackup, parseBackup } from '@/core/backup';
import { translationRowDoc } from '@/core/i18n';
import { initialIngredients, initialRecipes, type Ingredient, type Recipe } from '@/core/catalog';
import {
  ingredientUnitId,
  targetUnitFromInput,
  validateIngredientUnit,
  type DimensionCodes,
  type IngredientUnitDoc,
  type TargetUnit,
  type TargetUnitEditorInput,
} from '@/core/units';
import { DEFAULT_WEEKLY_PLAN, migrateDayPlan, type DayPlan } from '@/core/planning';
import type { IdFactory } from '@/core/shared';
import type { Versioned } from '@/core/sync';
import type { BackupImportResult, CatalogInitStats, SharedCollectionWriter, WriteResult } from '../ports';
import type { SyncedCollectionStore } from '../sync/SyncedCollectionStore';
import type { KitchenStore } from '../kitchen/KitchenStore';
import type { CatalogStore } from './CatalogStore';

export interface CatalogAdminDeps {
  /** Name of the cloud project shown to the admin */
  cloudName: string;
  newId: IdFactory;
  /** ISO date of now (backup file name and content) */
  nowIso: () => string;
}

/**
 * Catalog administration (backoffice). Every change shows at once on this device, then is
 * written to the database, which sends it live to every other device.
 */
export class CatalogAdmin {
  readonly cloudName: string;

  constructor(
    private readonly catalog: CatalogStore,
    private readonly recipesCloud: SharedCollectionWriter<Recipe>,
    private readonly ingredientsCloud: SharedCollectionWriter<Ingredient>,
    private readonly unitsCloud: SharedCollectionWriter<TargetUnit>,
    private readonly unitTranslationsCloud: SharedCollectionWriter<Versioned>,
    private readonly ingredientUnitsCloud: SharedCollectionWriter<IngredientUnitDoc>,
    private readonly ingredientUnitsLocal: SyncedCollectionStore<IngredientUnitDoc>,
    private readonly kitchen: KitchenStore,
    private readonly deps: CatalogAdminDeps
  ) {
    this.cloudName = deps.cloudName;
  }

  saveRecipe(recipe: Recipe): Promise<WriteResult> {
    this.catalog.recipes.putLocal(recipe);
    return this.recipesCloud.put(recipe);
  }

  deleteRecipe(recipeId: string): Promise<WriteResult> {
    this.catalog.recipes.removeLocal(recipeId);
    return this.recipesCloud.remove(recipeId);
  }

  saveIngredient(ingredient: Ingredient): Promise<WriteResult> {
    this.catalog.ingredients.putLocal(ingredient);
    return this.ingredientsCloud.put(ingredient);
  }

  // The unit editor writes the TARGET form (its own switch, chef-validated): the
  // document is directly consumable by the strict target-form reading.
  saveUnit(unit: TargetUnit): Promise<WriteResult> {
    this.catalog.units.putLocal(unit);
    return this.unitsCloud.put(unit);
  }

  /** Builds the target document of an editor submission (the id comes from the id
   *  factory — `UNT_…` by convention, never invented by the core). */
  buildTargetUnit(input: TargetUnitEditorInput, dimensions: DimensionCodes, editingId?: string): TargetUnit {
    return {
      ...(editingId ? { id: editingId } : { id: this.deps.newId('UNT') }),
      ...targetUnitFromInput(input, dimensions),
    };
  }

  /** Writes the French display name of one unit to the global i18n engine (one
   *  `unit_translations` row, never a duplicate). The physical id comes from the CORE
   *  (`translationRowDoc` — audit D m4: the deterministic `TRA_…` format lives in one
   *  place; the text is trimmed by the core builder). */
  async saveUnitName(unitId: string, nameFr: string): Promise<WriteResult> {
    return this.unitTranslationsCloud.put(translationRowDoc('unit', unitId, 'fr', { name: nameFr }));
  }

  /** Saves one per-ingredient equivalence row (D2/D3 administration): validated by the
   *  core, deterministic id `iu_<ingredient>_<unit>` (one row per couple, by construction). */
  buildIngredientUnit(ingredientId: string, row: Omit<IngredientUnitDoc, 'id'>): IngredientUnitDoc {
    const doc: IngredientUnitDoc = { ...row, id: ingredientUnitId(ingredientId, row.unit_id) };
    const problems = validateIngredientUnit(doc);
    if (problems.length) throw new Error(`invalid ingredient unit: ${problems[0].field} ${problems[0].problem}`);
    return doc;
  }

  saveIngredientUnit(row: IngredientUnitDoc): Promise<WriteResult> {
    this.ingredientUnitsLocal.putLocal(row);
    return this.ingredientUnitsCloud.put(row);
  }

  removeIngredientUnit(row: IngredientUnitDoc): Promise<WriteResult> {
    this.ingredientUnitsLocal.removeLocal(row.id);
    return this.ingredientUnitsCloud.remove(row.id);
  }

  deleteUnit(unitId: string): Promise<WriteResult> {
    this.catalog.units.removeLocal(unitId);
    return this.unitsCloud.remove(unitId);
  }

  /** Gives a new ingredient its id (then `saveIngredient` publishes it). */
  createIngredient(data: Omit<Ingredient, 'id'>): Ingredient {
    return { ...data, id: this.deps.newId('custom_ing') };
  }

  /** Sends every recipe and ingredient of this device to the database. */
  async pushAll(): Promise<WriteResult> {
    const { recipes, ingredients } = this.catalog.getState();
    const r = await this.recipesCloud.putAll(recipes);
    if (!r.ok) return r;
    return this.ingredientsCloud.putAll(ingredients);
  }

  /** Replaces the shared catalog with the built-in one (the others are removed everywhere). */
  async resetCloudCatalog(): Promise<WriteResult & { stats?: CatalogInitStats }> {
    this.catalog.recipes.replaceLocal(initialRecipes);
    this.catalog.ingredients.replaceLocal(initialIngredients);
    const r = await this.recipesCloud.replaceAll(initialRecipes);
    if (!r.ok) return r;
    const i = await this.ingredientsCloud.replaceAll(initialIngredients);
    if (!i.ok) return i;
    return {
      ok: true,
      stats: {
        recipes: initialRecipes.length,
        ingredients: initialIngredients.length,
        deleted: (r.removed ?? 0) + (i.removed ?? 0),
      },
    };
  }

  /** Reads the whole catalog again from the database. */
  pullFromCloud(): void {
    this.catalog.refreshAll();
  }

  /** Seeds an empty database with the built-in catalog (first admin connection). */
  async seedIfEmpty(): Promise<void> {
    if (await this.recipesCloud.isEmpty()) await this.recipesCloud.putAll(this.catalog.getState().recipes);
    if (await this.ingredientsCloud.isEmpty()) await this.ingredientsCloud.putAll(this.catalog.getState().ingredients);
  }

  /** Full backup as JSON text (dump). */
  exportBackup(): string {
    const { recipes, ingredients } = this.catalog.getState();
    const { weeklyPlan, favorites } = this.kitchen.getState();
    const groceryList = this.kitchen.groceryList;
    // Lot F1 § 13-B: the stock of entries travels as full envelopes (one per entry id) —
    // every language, quantity, date and annotation is kept through the round trip.
    const stock = this.kitchen.stock();
    return JSON.stringify(
      createBackup({ recipes, ingredients, weeklyPlan, favorites, groceryList, stock }, this.deps.nowIso()),
      null,
      2
    );
  }

  /** Restores a JSON backup on this device (every entry read through the domain). An
   *  absurdly large file is refused BEFORE any parse (lot F1 A4, AR-1 guard-rail): an
   *  explicit refusal, no memory hazard, no partial restore — the same failure verdict the
   *  interface already shows for a file that is not a backup. */
  importBackup(json: string): BackupImportResult {
    if (!backupImportWithinBound(json)) return { ok: false };
    let backup;
    try {
      backup = parseBackup(JSON.parse(json));
    } catch {
      return { ok: false };
    }
    if (!backup) return { ok: false };
    if (backup.recipes) this.catalog.recipes.replaceLocal(backup.recipes);
    if (backup.ingredients) this.catalog.ingredients.replaceLocal(backup.ingredients);
    if (backup.weeklyPlan) {
      const recipes = this.catalog.getState().recipes;
      this.kitchen.setWeeklyPlan(backup.weeklyPlan.map((day) => migrateDayPlan(day as DayPlan, recipes)));
    }
    if (backup.favorites) this.kitchen.setFavorites(backup.favorites);
    if (backup.groceryList) this.kitchen.setGroceryList(backup.groceryList);
    if (backup.stock) this.kitchen.setStock(backup.stock);
    return {
      ok: true,
      recipes: backup.recipes?.length ?? 0,
      ingredients: backup.ingredients?.length ?? 0,
      skipped: backup.skipped,
    };
  }

  /** Built-in catalog and default menu on this device. */
  resetLocalToDefaults(): void {
    this.catalog.recipes.replaceLocal(initialRecipes);
    this.catalog.ingredients.replaceLocal(initialIngredients);
    this.kitchen.setWeeklyPlan(DEFAULT_WEEKLY_PLAN);
  }
}
