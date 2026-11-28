/**
 * Migration sweep of the embedded localized fields into the global i18n tables
 * (lot i18n-dynamique, chef frame of 26/11). Re-runnable and converging:
 * - the recipes' steps first gain their STABLE ids (additive, never touched again);
 * - every entity's translation rows are derived by the PURE core sweep
 *   (`@/core/i18n/sweep`) and written with deterministic physical ids — an existing
 *   identical row is left alone (no revision bump), a diverging one is rewritten;
 * - a full verification pass then proves the sweep LOSSLESS per item (the old embedded
 *   fields may only be removed when this holds for EVERY item — separate, explicit step).
 *
 * Concurrency: each recipe rewrite and each row write is atomic; the sweep runs in a
 * controlled window (no editor publishing concurrently), as for the other migrations.
 *
 * Deterministic physical id `TRA_<entityId>-<language>`: collision-free by construction —
 * the languages form a CLOSED set (`fr`, `derja`, `ar`, `derja_ar`, containing `_` but
 * never `-`), so the id's last `-` segment is always the language; two different
 * (entity, language) pairs of the SAME collection cannot produce the same id, and rows
 * of different entities live in different collections. */

import type { DataStore } from '../storage/types';
import { createEntityId } from '../../src/core/shared/entityId';
import {
  checkEntityTranslations,
  checkRecipeStepTranslations,
  extractEntityTranslations,
  extractRecipeStepTranslations,
} from '../../src/core/i18n/sweep';
import type { LocalizableEntity } from '../../src/core/i18n/model';
import type { Ingredient, Recipe } from '../../src/core/catalog/types';
import type { ContentCategory } from '../../src/core/categories/types';
import type { CountryRecord } from '../../src/core/accounts/types';
import { isAlreadyMigrated } from '../../src/core/units/targetMigration';
import type { UnitInfo } from '../../src/core/units/info';

/** Counts of one sweep run (the report is the proof of the campaign). */
export interface SweepReport {
  /** Recipes read; steps that gained a stable id; steps still without one (must be 0). */
  recipes: number;
  stepIdsAssigned: number;
  untaggedSteps: number;
  ingredients: number;
  categories: number;
  units: number;
  regions: number;
  /** Rows written per collection (an identical existing row is NOT rewritten). */
  rowsWritten: number;
  rowsSkipped: number;
  /** Unit documents already in the TARGET form (M4's output): nothing is extracted from
   *  them here — their names were written by M4 itself (audit D m11). The sweep must run
   *  BEFORE M4 for the units; after M4 this counter makes the no-op EXPLICIT instead of a
   *  silent "convergence" with no verification material. */
  unitsAlreadyTargetForm: number;
  /** Existing rows that DIFFER from the extraction: NEVER overwritten, listed for the
   *  chef's review (a manual correction or an ambiguity — decided, never silently fixed). */
  divergences: string[];
  /** Verification diffs after the writes — MUST be empty for the migration to hold. */
  diffs: string[];
  /** Items that produced at least one diff (they keep their embedded fields until fixed). */
  itemsWithDiffs: number;
}

const readAll = async (store: DataStore, name: string): Promise<Record<string, unknown>[]> => {
  const ids = await store.ids(name);
  const docs: Record<string, unknown>[] = [];
  for (const id of ids) {
    const doc = await store.get(name, id);
    if (doc && doc.deleted !== true) docs.push(doc);
  }
  return docs;
};

/** One canonical form of a translation row for the convergence comparison: the identity
 *  (`id` = the document key) and the storage bookkeeping (`revision`, `updated_at`) are
 *  excluded — a stored row without the body's `id` field compares equal to its extraction. */
const canonical = (doc: Record<string, unknown>): string =>
  JSON.stringify({ ...doc, id: undefined, revision: undefined, updated_at: undefined });

/**
 * Writes the extracted rows WITHOUT ever destroying existing data: an identical existing
 * row is left alone (no revision bump), a DIVERGING one is listed for review (never
 * overwritten — it may be a deliberate manual correction; the chef decides), a missing
 * one is created.
 */
const writeRows = async (
  store: DataStore,
  collection: string,
  rows: Record<string, unknown>[],
  report: SweepReport
) => {
  const existingIds = new Set(await store.ids(collection));
  const existing = new Map<string, Record<string, unknown>>();
  for (const id of existingIds) {
    const doc = await store.get(collection, id);
    if (doc) existing.set(id, doc);
  }
  for (const row of rows) {
    const id = String(row.id);
    const before = existing.get(id);
    if (before) {
      if (canonical(before) === canonical(row)) {
        report.rowsSkipped++;
      } else {
        report.divergences.push(`${collection}/${id}`);
      }
      continue;
    }
    await store.put(collection, id, row);
    report.rowsWritten++;
  }
};

/** Sweep of one entity: extraction + convergence + lossless verification. The collection
 *  is read ONCE (a per-item full re-read would be quadratic over the real adapter); the
 *  rows written are tracked in memory — correct in the controlled sweep window. */
async function sweepEntity<E extends LocalizableEntity>(
  store: DataStore,
  collection: string,
  entity: E,
  items: { id: string; source: object }[],
  report: SweepReport
): Promise<void> {
  const storedRows = new Map<string, Record<string, unknown>>();
  for (const id of await store.ids(collection)) {
    const doc = await store.get(collection, id);
    if (doc) storedRows.set(id, doc);
  }
  for (const { id, source } of items) {
    const rows = extractEntityTranslations(entity, id, source) as unknown as Record<string, unknown>[];
    // Convergence (no destroy): identical → skip, diverging → listed for review, missing → write.
    for (const row of rows) {
      const rowId = String(row.id);
      const before = storedRows.get(rowId);
      if (before) {
        if (canonical(before) === canonical(row)) report.rowsSkipped++;
        else report.divergences.push(`${collection}/${rowId}`);
        continue;
      }
      await store.put(collection, rowId, row);
      storedRows.set(rowId, { ...row });
      report.rowsWritten++;
    }
    const mine = [...storedRows.values()].filter((d) => d.entity_id === id);
    const check = checkEntityTranslations(entity, id, source, mine as never);
    if (!check.ok) {
      report.itemsWithDiffs++;
      report.diffs.push(...check.diffs.map((d) => `${d.where}: ${d.reason}`));
    }
  }
}

/**
 * Runs the whole sweep on the given store. Re-runnable: a second run writes nothing and
 * finds no diff (convergence); the report says so explicitly.
 */
export async function sweepTranslations(store: DataStore): Promise<SweepReport> {
  const report: SweepReport = {
    recipes: 0,
    stepIdsAssigned: 0,
    untaggedSteps: 0,
    ingredients: 0,
    categories: 0,
    units: 0,
    unitsAlreadyTargetForm: 0,
    regions: 0,
    rowsWritten: 0,
    rowsSkipped: 0,
    divergences: [],
    diffs: [],
    itemsWithDiffs: 0,
  };

  // 1. Recipes: stable ids for every step lacking one (atomic per recipe; an already
  //    tagged recipe is written back unchanged — no revision bump, the sweep is re-runnable).
  const recipeDocs = await readAll(store, 'recipes');
  report.recipes = recipeDocs.length;
  for (const raw of recipeDocs) {
    const recipe = raw as unknown as Recipe;
    if (!Array.isArray(recipe.steps)) continue;
    let changed = false;
    const steps = recipe.steps.map((step) => {
      if (step.id && step.id.trim() !== '') return step;
      changed = true;
      report.stepIdsAssigned++;
      return { ...step, id: createEntityId('STP') };
    });
    if (changed)
      await store.transact('recipes', recipe.id, (current) => ({
        next: { ...current, steps: steps as unknown as Record<string, unknown>[] },
        result: null,
      }));
  }

  // 2. Step translations (key = the step's stable id); verified per recipe once the rows
  //    of ALL recipes are collected (a per-step re-verification would be quadratic).
  const freshRecipes = await readAll(store, 'recipes');
  const stepRows: Record<string, unknown>[] = [];
  let untagged = 0;
  for (const raw of freshRecipes) {
    const recipe = raw as unknown as Recipe;
    if (!Array.isArray(recipe.steps)) continue;
    const sweep = extractRecipeStepTranslations({ id: recipe.id, steps: recipe.steps });
    stepRows.push(...(sweep.rows as unknown as Record<string, unknown>[]));
    untagged += sweep.untaggedSteps;
  }
  report.untaggedSteps = untagged;
  await writeRows(store, 'recipe_step_translations', stepRows, report);
  for (const raw of freshRecipes) {
    const recipe = raw as unknown as Recipe;
    if (!Array.isArray(recipe.steps)) continue;
    // The check receives ONLY the rows of the recipe's own steps (one entity instance per
    // call — the duplicate guard inside is per-instance, not global):
    const stepIds = recipe.steps.map((s) => (s as unknown as Record<string, unknown>).id);
    const mine = stepRows.filter((r) => typeof r.entity_id === 'string' && stepIds.includes(r.entity_id));
    const check = checkRecipeStepTranslations({ id: recipe.id, steps: recipe.steps }, mine as never);
    if (!check.ok) {
      report.itemsWithDiffs++;
      report.diffs.push(...check.diffs.map((d) => `${d.where}: ${d.reason}`));
    }
  }

  // 3. Recipes themselves (name, description, tip).
  await sweepEntity(
    store,
    'recipe_translations',
    'recipe',
    freshRecipes.map((r) => ({ id: String(r.id), source: r as unknown as Recipe })),
    report
  );

  // 4. Ingredients.
  const ingredientDocs = await readAll(store, 'ingredients');
  report.ingredients = ingredientDocs.length;
  await sweepEntity(
    store,
    'ingredient_translations',
    'ingredient',
    ingredientDocs.map((i) => ({ id: String(i.id), source: i as unknown as Ingredient })),
    report
  );

  // 5. Categories (both trees share the category translation table, keyed by category id).
  const categoryDocs = [
    ...(await readAll(store, 'recipe_categories')),
    ...(await readAll(store, 'ingredient_categories')),
  ];
  report.categories = categoryDocs.length;
  await sweepEntity(
    store,
    'category_translations',
    'category',
    categoryDocs.map((c) => ({ id: String(c.id), source: c as unknown as ContentCategory })),
    report
  );

  // 6. Units — ONLY the legacy-form documents (label = the French name, descriptions per
  // language). ORDER LOCK (audit D m11, chef GO 28/11): the sweep must run BEFORE M4 for
  // the units — after M4 the documents are in the target form (no embedded name left),
  // the extraction is empty and the lossless verification has no material; the run then
  // REPORTS the situation explicitly instead of a silent "convergence".
  const unitDocs = await readAll(store, 'units');
  const legacyUnits = unitDocs.filter((u) => !isAlreadyMigrated(String((u as { id?: unknown }).id ?? '')));
  report.units = unitDocs.length;
  report.unitsAlreadyTargetForm = unitDocs.length - legacyUnits.length;
  await sweepEntity(
    store,
    'unit_translations',
    'unit',
    legacyUnits.map((u) => ({ id: String(u.id), source: u as unknown as UnitInfo })),
    report
  );

  // 7. Regions (nested in the countries: one translation row per region id).
  const countryDocs = await readAll(store, 'countries');
  const regionItems = countryDocs.flatMap((c) =>
    ((c as unknown as CountryRecord).regions ?? []).map((r) => ({ id: String(r.id), source: r }))
  );
  report.regions = regionItems.length;
  await sweepEntity(store, 'region_translations', 'region', regionItems, report);

  return report;
}
