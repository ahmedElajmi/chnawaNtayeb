/** Categories every ingredient was sorted in before they were managed (see @/core/categories). */
export type BuiltInIngredientCategory =
  | 'vegetables'
  | 'fruits'
  | 'meats'
  | 'fish'
  | 'dairy_eggs'
  | 'grains_pasta'
  | 'spices_condiments'
  | 'canned_pantry'
  | 'other';

/** Id of an ingredient category: a built-in one or one created in the backoffice. */
export type IngredientCategory = string;

export const INGREDIENT_CATEGORIES: BuiltInIngredientCategory[] = [
  'vegetables',
  'fruits',
  'meats',
  'fish',
  'dairy_eggs',
  'grains_pasta',
  'spices_condiments',
  'canned_pantry',
  'other',
];

export interface Ingredient {
  id: string;
  name_fr: string;
  name_derja: string;
  name_ar: string;
  /** Derja in Arabic letters (optional variant; empty → Arabic, see LANGUAGES) */
  name_derja_ar?: string;
  /** Id of its category (managed in the backoffice, see @/core/categories) */
  category: IngredientCategory;
  icon?: string;
  /** Unit the market price refers to — **the id of a central-registry unit**, or null.
   *  Renamed from the legacy `unit_default` (lot F2-L2-a2, migration M2 v2, chef-validated:
   *  this field holds ONLY a genuine registry unit id or null — a historical label never
   *  poses as an id). The written form of every value that was a label is preserved
   *  verbatim in `default_purchase_unit_legacy_label`; null = the label is unresolved
   *  (presence only, until a manual determination — never matched approximately). */
  default_purchase_unit_id: string | null;
  /** Explicit transitional field (lot F2-L2-a2 v2, chef-validated): the historical
   *  label preserved verbatim when migration M2 writes a registry unit id (or parks the
   *  unresolved label) into `default_purchase_unit_id`. NEVER interpreted, NEVER
   *  converted, never invented; written only by the migration or the audit application. */
  default_purchase_unit_legacy_label?: string;
  /** Unit every equivalence of this ingredient is relative to (central registry, lot
   *  F2-L2-a1). Absent = no quantitative availability analysis for this ingredient
   *  (presence only) until the chef validates the reference audit — NEVER deduced from
   *  `default_purchase_unit_id`, never initialized with an invented value. */
  conversion_reference_unit_id?: string;
  /** Per-ingredient written-form aliases (D5 N3, chef arbitrage 28/11): a recipe-line
   *  form this ingredient is known under, resolved to an existing registry unit id —
   *  e.g. `"baguette": "piece"`. NEVER a global alias, NEVER a factor, never a new unit:
   *  the target must be an existing unit (validated in the backoffice against the live
   *  registry). Absent = no per-ingredient form. */
  written_unit_aliases?: Record<string, string>;
  /** Market prices vary: lowest and highest price of one purchase unit, in DT (min <= max) */
  price_min_tnd: number;
  price_max_tnd: number;
  /** Optional photo (https link set by the chef); a category visual is shown when absent */
  image_url?: string;
  /** Version set by the database on every write (incremental sync, see @/core/sync) */
  revision?: number;
}

/** Lowest and highest amount in DT */
export interface PriceRange {
  min: number;
  max: number;
}

/**
 * How much an ingredient matters for a recipe (used by the matching engine):
 * - key: the dish does not exist without it (merguez in an ojja merguez, frik in a chorba frik)
 * - secondary: needed, but the dish still makes sense if you buy 1 or 2 of them
 * - staple: salt, oil, spices... never blocks a recipe
 */
export type IngredientRole = 'key' | 'secondary' | 'staple';

export interface RecipeIngredient {
  ingredient_id: string;
  quantity_base: number; // For base_servings (e.g. 4 people)
  unit: string;
  is_optional?: boolean;
  role?: IngredientRole; // inferred when missing (see ./roles.ts)
  substitutes?: string[]; // ingredient ids that can replace this one in this recipe
}

export interface RecipeStep {
  /** Stable technical id, OPTIONAL for the legacy steps (the global i18n sweep assigns it
   *  before migrating the instructions — additive evolution, old data stays readable). */
  id?: string;
  step_number: number;
  instruction_fr: string;
  instruction_derja: string;
  instruction_ar: string;
  instruction_derja_ar?: string;
}

/** Chef's tip in every content language (same shape as LocalizedText). */
export interface ChefTip {
  fr: string;
  derja: string;
  ar: string;
  derja_ar?: string;
}

/** Course of a dish. Old values (express, kaskrout, soupe) are converted by ./course.ts */
export type MealCategory = 'entree' | 'plat_principal' | 'dessert';
export const MEAL_CATEGORIES: MealCategory[] = ['entree', 'plat_principal', 'dessert'];
export type CuisineType = 'traditionnelle' | 'rapide' | 'economique' | 'vegetarienne' | 'familiale' | 'internationale';
export type Difficulty = 'facile' | 'moyen' | 'avance';

export interface Recipe {
  id: string;
  slug: string;
  name_fr: string;
  name_derja: string;
  name_ar: string;
  description_fr: string;
  description_derja: string;
  description_ar: string;
  /** Derja in Arabic letters (optional variants of the name and description) */
  name_derja_ar?: string;
  description_derja_ar?: string;
  image_url: string;
  prep_time_minutes: number;
  cook_time_minutes: number;
  base_servings: number;
  estimated_cost_tnd: number;
  /** Course ("type of dish"): fixed, the engine and the planner rely on it */
  category: MealCategory;
  /** Categories managed in the backoffice (any level of their tree, several per recipe) */
  category_ids?: string[];
  cuisine_type: CuisineType;
  difficulty: Difficulty;
  ingredients: RecipeIngredient[];
  steps: RecipeStep[];
  chef_tip: ChefTip;
  is_published: boolean;
  /** Balanced / light dish, set by the admin ("Healthy" badge and filters) */
  is_healthy?: boolean;
  /** Optional YouTube link showing how to cook the dish (nothing is displayed when absent or invalid) */
  video_url?: string;
  /** Version set by the database on every write (incremental sync, see @/core/sync) */
  revision?: number;
}
