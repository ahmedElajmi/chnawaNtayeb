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
  /** Unit the market price refers to (one purchase unit: kg, 100 g, paquet (500 g)…).
   *  Renamed from the legacy `unit_default` (lot F2-L2-a2, migration M2: the old field is
   *  always readable, moved once, never re-emitted). Pending the reference audit (F2-L2-a1,
   *  chef review): the value stays the written LABEL, verbatim — never presented as a
   *  registry id, never matched approximately; the audit application (after the chef's
   *  review) writes the registry unit id here and parks the original label in
   *  `default_purchase_unit_legacy_label`. Unresolved labels keep the raw value — nothing
   *  is invented, the foreign-key validation applies from the audit application on. */
  default_purchase_unit_id: string;
  /** Explicit transitional field (lot F2-L2-a1, chef-validated mechanism): the historical
   *  label preserved when the audit application replaces the label with a registry unit id
   *  (or when the label stays unresolved — presence only until a manual determination).
   *  NEVER interpreted, NEVER converted, never invented; written only by the audit
   *  application, never by M2 (which moves the value verbatim). */
  default_purchase_unit_legacy_label?: string;
  /** Unit every equivalence of this ingredient is relative to (central registry, lot
   *  F2-L2-a1). Absent = no quantitative availability analysis for this ingredient
   *  (presence only) until the chef validates the reference audit — NEVER deduced from
   *  `default_purchase_unit_id`, never initialized with an invented value. */
  conversion_reference_unit_id?: string;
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
