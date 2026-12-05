import { type Ingredient, type Recipe, type RecipeIngredient, type RecipeStep } from './types';
import { migrateIngredient, migrateIngredientPurchaseUnit, migrateRecipes } from './migrations';
import { initialIngredients } from './seed/initialIngredients';
import { normalizeRecipe } from './course';
import { hasAnyText, localizedField, trimLocalized, withLocalizedField, withoutUndefined } from '../shared';
import { hasImplausibleUnitPrice } from './costEstimate';
import { seedUnitLookup, type RegistryUnitLookup } from '../units';

/** Part of the edited object an error is about, so a form can show it next to the right field. */
export type CheckedField = 'name' | 'ingredients' | 'steps' | 'video' | 'price' | 'unit' | 'unit-unknown' | 'photo';

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string; field?: CheckedField };

const trim = (s: string | undefined) => (s ?? '').trim();

/** Steps without any text are dropped, the others are trimmed and numbered 1..n; a stable
 *  id already present survives (the global i18n lot keys the step translations on it). */
export function normalizeSteps(steps: RecipeStep[]): RecipeStep[] {
  return steps
    .filter((s) => hasAnyText(localizedField(s, 'instruction')))
    .map((s, i) =>
      withLocalizedField(
        { ...s, step_number: i + 1 } as RecipeStep,
        'instruction',
        localizedField(s, 'instruction'),
        true
      )
    );
}

/** Gives a stable id to every step that lacks one (legacy data, newly added rows); the
 *  generator is INJECTED (pure core). Existing ids are kept verbatim — an edited step
 *  keeps its identity, the translations already stored never orphan. Steps use their OWN
 *  prefix `STP_` (chef decision 26/11): strictly distinct from the recipes' `REC_`. */
export function assignStepIds(steps: RecipeStep[], newId: (prefix: string) => string): RecipeStep[] {
  return steps.map((s) => (s.id && s.id.trim() !== '' ? s : { ...s, id: newId('STP') }));
}

/**
 * Rules of a recipe written by the chef: French name, at least one ingredient
 * and at least one preparation step written in French (the other languages
 * fall back to French when empty). Returns the cleaned recipe.
 */
export function validateRecipe(recipe: Recipe): Checked<Recipe> {
  if (!trim(recipe.name_fr))
    return { ok: false, field: 'name', error: 'Le nom de la recette en français est obligatoire.' };
  if (recipe.ingredients.length === 0)
    return { ok: false, field: 'ingredients', error: 'Ajoutez au moins un ingrédient.' };
  const steps = normalizeSteps(recipe.steps);
  if (steps.length === 0) return { ok: false, field: 'steps', error: 'Ajoutez au moins une étape de préparation.' };
  const missing = steps.find((s) => !s.instruction_fr);
  if (missing)
    return { ok: false, field: 'steps', error: `L'étape ${missing.step_number} doit être écrite en français.` };
  // A cleared optional field (role, optional flag, substitutes...) must be absent, not `undefined`
  return {
    ok: true,
    value: withoutUndefined({
      ...withLocalizedField(
        withLocalizedField(recipe, 'name', localizedField(recipe, 'name'), true),
        'description',
        localizedField(recipe, 'description'),
        true
      ),
      chef_tip: trimLocalized(recipe.chef_tip ?? { fr: '', derja: '', ar: '' }),
      steps,
    }),
  };
}

/**
 * A photo link set by the chef: empty means "no photo" (undefined), otherwise it
 * must be a full https address. Returns null when the link is not valid.
 */
export function parseImageUrl(raw: string | undefined): string | undefined | null {
  const value = trim(raw);
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Rules of an ingredient edited by the chef: French name and unit required,
 * price range with 0 <= min <= max, optional https photo link; empty derja /
 * Arabic names take the French name.
 */
/** Validates an ingredient edited by the chef. The registry lookup is injectable: the
 *  backoffice passes the LIVE registry (the central `units` registry + the global i18n
 *  names, lot F2-L2-c) so custom units resolve; the default is the seed (the code's own
 *  tables). The legacy `unit_aliases` structure was REMOVED (27/11): written forms
 *  resolve by id, code, symbol, localized names and the runtime tokens of the seed. */
export function validateIngredient(
  ingredient: Ingredient,
  lookup: RegistryUnitLookup = seedUnitLookup()
): Checked<Ingredient> {
  const name_fr = trim(ingredient.name_fr);
  if (!name_fr) return { ok: false, field: 'name', error: "Le nom de l'ingrédient en français est obligatoire." };
  const written = trim(ingredient.default_purchase_unit_id ?? ingredient.default_purchase_unit_legacy_label ?? '');
  if (!written) return { ok: false, field: 'unit', error: "L'unité est obligatoire." };
  // Foreign-key validation (lot F2-L2-a2 v2, exact, never approximate): the written unit
  // must resolve to a central-registry unit — by id or by exact label/alias. An unknown
  // unit is refused (nothing is invented): the unit is registered first (backoffice,
  // lot F2-L2-c adds the in-editor creation).

  const resolved = lookup.byId(written)?.id ?? lookup.byToken(written)?.id ?? null;
  if (!resolved)
    return {
      ok: false,
      field: 'unit-unknown',
      error: `Unité « ${written} » inconnue du registre central : enregistrez d'abord l'unité (administrateur › Ingrédients › Unités).`,
    };
  const min = Number(ingredient.price_min_tnd);
  if (!Number.isFinite(min) || min < 0)
    return { ok: false, field: 'price', error: 'Le prix minimum doit être un nombre positif.' };
  const max = Number(ingredient.price_max_tnd);
  if (!Number.isFinite(max) || max < min)
    return { ok: false, field: 'price', error: 'Le prix maximum doit être supérieur ou égal au prix minimum.' };
  // The plausibility check reads the WRITTEN label ('100 g'), never the slug id.
  // The plausibility check reads the WRITTEN form the editor provides, never the slug id.
  const plausibilityLabel = written;
  if (hasImplausibleUnitPrice({ unit: plausibilityLabel, price_max_tnd: max }))
    return {
      ok: false,
      field: 'unit',
      error: `Ce prix ne peut pas être celui d'un seul « ${plausibilityLabel} » : indiquez l'unité d'achat réelle (ex. 100 g, 250 g, kg, paquet (500 g)).`,
    };
  const image_url = parseImageUrl(ingredient.image_url);
  if (image_url === null)
    return {
      ok: false,
      field: 'photo',
      error: 'Le lien de la photo doit être une adresse complète commençant par https://',
    };
  const { image_url: _previous, name_derja_ar: _variant, ...rest } = ingredient;
  // The historical written form is preserved verbatim when it differs from the id.
  const legacyLabel =
    trim(ingredient.default_purchase_unit_legacy_label) ?? (written !== resolved ? written : undefined);
  return {
    ok: true,
    value: {
      ...rest,
      name_fr,
      name_derja: trim(ingredient.name_derja) || name_fr,
      name_ar: trim(ingredient.name_ar) || name_fr,
      // Optional variants stay empty (they fall back to their family, see LANGUAGES)
      ...(trim(ingredient.name_derja_ar) ? { name_derja_ar: trim(ingredient.name_derja_ar) } : {}),
      default_purchase_unit_id: resolved,
      default_purchase_unit_legacy_label: legacyLabel,
      price_min_tnd: min,
      price_max_tnd: max,
      ...(image_url ? { image_url } : {}),
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Recipe read back from outside (unsaved draft, backup file): returns null
 * unless it has the shape of a recipe (id, names, numbers, ingredient and step lists).
 * It is validated again (validateRecipe) when the chef saves it.
 */
export function parseStoredRecipe(raw: unknown): Recipe | null {
  if (!isObject(raw)) return null;
  const textKeys = ['id', 'name_fr', 'name_derja', 'name_ar', 'description_fr', 'description_derja', 'description_ar'];
  if (!textKeys.every((k) => typeof raw[k] === 'string')) return null;
  if (!Array.isArray(raw.ingredients) || !Array.isArray(raw.steps)) return null;
  const ingredientsOk = raw.ingredients.every(
    (i) => isObject(i) && typeof i.ingredient_id === 'string' && typeof i.quantity_base === 'number'
  );
  const stepsOk = raw.steps.every((s) => isObject(s) && typeof s.instruction_fr === 'string');
  const numbersOk = ['prep_time_minutes', 'cook_time_minutes', 'base_servings', 'estimated_cost_tnd'].every(
    (k) => typeof raw[k] === 'number'
  );
  if (!ingredientsOk || !stepsOk || !numbersOk) return null;
  // Every ingredient line carries a unit: a stored copy may predate the unit or lose it (old
  // device copy, old export), and an absent unit would later crash the unit display. The unit of
  // the built-in catalog is used when the ingredient is known there, '' otherwise (a missing unit
  // stays bare on screen — nothing is invented).
  const builtInUnitById = new Map(initialIngredients.map((i) => [i.id, i.default_purchase_unit_id] as const));
  const ingredients = raw.ingredients.map((i) => {
    const item = i as unknown as RecipeIngredient;
    if (typeof item.unit === 'string' && item.unit.trim() !== '') return item;
    return { ...item, unit: builtInUnitById.get(item.ingredient_id) ?? '' };
  });
  return normalizeRecipe({ ...(raw as unknown as Recipe), ingredients });
}

/**
 * Reads an ingredient coming from outside (database, backup, device copy): id, French name,
 * unit and category are required; prices and photo are brought up to date (migrateIngredient).
 */
export function parseStoredIngredient(raw: unknown): Ingredient | null {
  if (!isObject(raw)) return null;
  // Migration M2 v2 (lot F2-L2-a2): the legacy `unit_default` moves to the model —
  // `default_purchase_unit_id` = registry unit id or null, the written form preserved
  // verbatim in `default_purchase_unit_legacy_label` — old documents, documents migrated
  // by the v1 rename and backups converge; the legacy field is never re-emitted as the id.
  const renamed = migrateIngredientPurchaseUnit(raw as Record<string, unknown>);
  const textsOk = ['id', 'name_fr'].every(
    (k) => typeof renamed[k] === 'string' && (renamed[k] as string).trim() !== ''
  );
  if (!textsOk) return null;
  // The purchase unit is a registry id or null (unresolved: presence only).
  const unit = renamed.default_purchase_unit_id;
  if (unit !== null && (typeof unit !== 'string' || unit.trim() === '')) return null;
  const legacyLabel = renamed.default_purchase_unit_legacy_label;
  if (legacyLabel !== undefined && (typeof legacyLabel !== 'string' || legacyLabel.trim() === '')) return null;
  const reference = renamed.conversion_reference_unit_id;
  if (reference !== undefined && (typeof reference !== 'string' || reference.trim() === '')) return null;
  // D5 N3: per-ingredient written-form aliases — shape only here (the TARGET is validated
  // against the live registry by the backoffice); a malformed map is never emitted.
  const rawAliases = renamed.written_unit_aliases;
  if (rawAliases !== undefined) {
    if (typeof rawAliases !== 'object' || rawAliases === null || Array.isArray(rawAliases)) return null;
    const aliasEntries = Object.entries(rawAliases as Record<string, unknown>).filter(
      ([form, target]) =>
        typeof form === 'string' && form.trim() !== '' && typeof target === 'string' && target.trim() !== ''
    );
    const aliases: Record<string, string> = {};
    for (const [form, target] of aliasEntries) aliases[form.trim()] = (target as string).trim();
    if (Object.keys(aliases).length > 0)
      (renamed as { written_unit_aliases?: Record<string, string> }).written_unit_aliases = aliases;
  }
  const withNames = {
    ...renamed,
    // A category deleted or never known keeps the ingredient readable, in "Other"
    category:
      typeof renamed.category === 'string' && /^[a-z0-9_-]{1,64}$/.test(renamed.category) ? renamed.category : 'other',
    name_derja: typeof renamed.name_derja === 'string' ? renamed.name_derja : '',
    name_ar: typeof renamed.name_ar === 'string' ? renamed.name_ar : '',
  };
  return migrateIngredient(withNames as unknown as Parameters<typeof migrateIngredient>[0]);
}

const keepValid = <T>(list: readonly unknown[], read: (raw: unknown) => T | null): T[] =>
  list.flatMap((raw) => {
    const value = read(raw);
    return value === null ? [] : [value];
  });

/** Recipes from outside, invalid ones left out, brought up to date. */
export const parseStoredRecipes = (list: readonly unknown[]): Recipe[] =>
  migrateRecipes(keepValid(list, parseStoredRecipe));

/** Ingredients from outside, invalid ones left out, brought up to date. */
export const parseStoredIngredients = (list: readonly unknown[]): Ingredient[] =>
  keepValid(list, parseStoredIngredient);
