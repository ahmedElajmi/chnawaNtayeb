import { useCallback, useEffect, useMemo } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router';
import {
  browseRecipes,
  engineStockView,
  stockSuggestions,
  type FilterOptions,
  type MatchContext,
  type MatchingResult,
} from '@/core/matching';
import {
  useCatalog,
  useCategories,
  useContainer,
  useKitchen,
  useMatchingSettings,
  useSearchMatches,
  useStore,
  useUnitRegistryLookup,
} from '@/app/ContainerContext';
import { categoryWithDescendants } from '@/core/categories';
import { recipePath, type RecipeListPath } from '@/shared/paths';
import { parseRecipeFilters, serializeRecipeFilters, type RecipeFilters } from './recipeFilters';
import { rememberRecipeFilters } from './filterMemory';

export interface RecipeMatches {
  ready: MatchingResult[];
  almost: MatchingResult[];
  ideas: MatchingResult[];
}

const toFilterOptions = (
  filters: RecipeFilters,
  searchMatches?: ReadonlyMap<string, number>,
  categoryIds?: ReadonlySet<string>
): FilterOptions => ({
  maxBudget: filters.maxBudget,
  maxTotalTime: filters.maxTime,
  cuisineType: filters.cuisine,
  category: filters.course,
  healthyOnly: filters.healthyOnly,
  searchQuery: filters.query,
  searchMatches,
  categoryIds,
});

/** Shared inputs of the two recipe lists. */
function useMatchingInputs(filters: RecipeFilters) {
  const { recipes, ingredients } = useCatalog();
  const { presence, favorites } = useKitchen();
  const { config } = useMatchingSettings();
  const searchMatches = useSearchMatches('recipes', filters.query ?? '');
  const { tree } = useCategories('recipe');
  // The quantitative layer (F2): the conversion knowledge is read LIVE from the registry
  // store (equivalences edited in the backoffice are taken into account immediately, no
  // redeployment), and the stock is projected from the F1 envelopes on every kitchen change.
  const container = useContainer();
  useStore(container.unitRegistry);
  const lookup = useUnitRegistryLookup();
  const { kitchen } = useKitchen();
  // The imperative `kitchen.stock()` read re-derives the projection per visible change of
  // the presence list — the lint flags these deps as non-reactive on purpose.
  const stockView = useMemo(
    () => engineStockView(kitchen.stock()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presence]
  );
  const unitDocs = useMemo(
    () => container.unitRegistry.getState().ingredientUnits.filter((row) => row.deleted !== true),
    [container.unitRegistry, stockView]
  );
  // A category also holds the recipes of its sub-categories; an unknown one filters nothing
  const categoryIds = useMemo(
    () =>
      filters.category && tree.byId.has(filters.category) ? categoryWithDescendants(tree, filters.category) : undefined,
    [filters.category, tree]
  );
  return useMemo(() => {
    const keep = (list: MatchingResult[]) =>
      filters.favoritesOnly ? list.filter((r) => favorites.includes(r.recipe.id)) : list;
    const ctx: MatchContext = {
      catalog: ingredients,
      config,
      stock: stockView.entries,
      exhaustedIds: stockView.exhaustedIds,
      unitDocs,
      lookup,
    };
    return { recipes, presence, options: toFilterOptions(filters, searchMatches, categoryIds), ctx, keep };
  }, [
    recipes,
    ingredients,
    presence,
    favorites,
    filters,
    config,
    searchMatches,
    categoryIds,
    stockView,
    unitDocs,
    lookup,
  ]);
}

/** Recipes the user can cook with their stock, grouped by tier, with the given filters applied (none when the stock is empty). */
export function useRecipeMatches(filters: RecipeFilters): RecipeMatches {
  const { recipes, presence, options, ctx, keep } = useMatchingInputs(filters);
  return useMemo(() => {
    const result = stockSuggestions(recipes, presence, options, ctx);
    return { ready: keep(result.ready), almost: keep(result.almost), ideas: keep(result.ideas) };
  }, [recipes, presence, options, ctx, keep]);
}

/** Every recipe of the catalog with the given filters applied (stock suggestions first). */
export function useRecipeCatalog(filters: RecipeFilters): MatchingResult[] {
  const { recipes, presence, options, ctx, keep } = useMatchingInputs(filters);
  return useMemo(() => keep(browseRecipes(recipes, presence, options, ctx)), [recipes, presence, options, ctx, keep]);
}

/** State carried by the recipe address when it is opened over another screen. */
export interface RecipeOverlayState {
  background?: Location;
}

/** Opens a recipe at /recette/<slug>, on top of the current screen (back closes it). */
export function useOpenRecipe(): (recipeId: string) => void {
  const navigate = useNavigate();
  const location = useLocation();
  const { recipes } = useCatalog();
  return useCallback(
    (recipeId: string) => {
      const recipe = recipes.find((r) => r.id === recipeId);
      if (!recipe) return;
      const background = (location.state as RecipeOverlayState | null)?.background ?? location;
      navigate(recipePath(recipe.slug), { state: { background } satisfies RecipeOverlayState });
    },
    [navigate, location, recipes]
  );
}

/**
 * Filters of a recipe list screen, read from and written to its address.
 * While a recipe is open on top of the list, the list keeps the filters of the address it came from.
 */
export function useRecipeFiltersInUrl(
  pathname: RecipeListPath
): [RecipeFilters, (patch: Partial<RecipeFilters>) => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const background = (location.state as RecipeOverlayState | null)?.background;
  const search = background?.pathname === pathname ? background.search : location.search;
  const filters = useMemo(() => parseRecipeFilters(search), [search]);
  useEffect(() => rememberRecipeFilters(filters), [filters]);

  const update = useCallback(
    (patch: Partial<RecipeFilters>) =>
      navigate({ pathname, search: serializeRecipeFilters({ ...filters, ...patch }) }, { replace: true }),
    [navigate, filters, pathname]
  );
  return [filters, update];
}
