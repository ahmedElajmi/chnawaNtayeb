import type { MatchingConfig } from './config';
import type { RecipeFacts } from './analysis';
import type { MatchTier } from './types';

export interface TierSituation {
  /** Nothing in the stock: browsing mode, every recipe is an idea */
  stockIsEmpty: boolean;
  /** The user searched a dish by name: unrelated recipes are still shown */
  isSearching: boolean;
}

/**
 * - ready: nothing to buy, and the recipe uses the stock;
 * - almost: one or two purchases (a missing key ingredient only when it is the single purchase);
 * - ideas: related to the stock (at least one key ingredient available; for a recipe without
 * key ingredient, several used stock ingredients);
 * - null: unrelated, not shown (unless searched by name).
 */
export function classifyRecipe(
  facts: RecipeFacts,
  situation: TierSituation,
  { tiers }: Pick<MatchingConfig, 'tiers'>
): MatchTier | null {
  if (situation.stockIsEmpty) return 'ideas';

  const toBuy = facts.missingKey.length + facts.missingSecondary.length;
  const usesStock = facts.presentUsed > 0;

  if (usesStock && toBuy === 0) return 'ready';
  if (
    usesStock &&
    toBuy <= tiers.almostMaxToBuy &&
    facts.missingKey.length <= tiers.almostMaxMissingKey &&
    (facts.missingKey.length === 0 || toBuy <= tiers.almostMaxToBuyWhenKeyMissing)
  ) {
    return 'almost';
  }
  // A dish whose key ingredients are all missing is not an idea for this stock
  if (usesStock && facts.keyAvailable > 0) return 'ideas';
  if (facts.keyTotal === 0 && facts.presentUsed >= tiers.ideasMinPresentUsedWithoutKey) return 'ideas';
  return situation.isSearching ? 'ideas' : null;
}
