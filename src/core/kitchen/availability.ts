/**
 * Availability assessment (lot F2-L2-d): an honest verdict for one recipe's needs against
 * what the stock holds — never a verdict built on an unknown quantity or a dubious
 * conversion. Single source of conversions: the ingredient-aware service (CT-A3); the
 * mode gate is `quantitativeAnalysisAllowed` (CT-A1, chef clarification): a context
 * without a reference unit forbids every quantitative conclusion (presence only).
 *
 * Four conclusions, never merged:
 * - `confirmed` — the need is covered by exact knowledge (exact conversion, presence
 *   alone for a presence-only need, or the explicit absence rule below);
 * - `estimated` — the need is covered only through a marked approximation (the estimate
 *   is part of the verdict, never silent);
 * - `insufficient-demonstrated` — the ONLY conclusion that may say « missing »: exact
 *   knowledge proves the stock too small, or the ingredient is not in the stock at all;
 * - `indeterminate` — nothing honest can be said (unknown quantity, conversion
 *   impossible, estimate suggesting a shortfall, quantitative analysis not allowed):
 *   presence is known, never « missing » (C2 correction, chef-validated).
 *
 * Non-bornes rule (chef-validated): an estimate — and a stock quantity that is unknown —
 * NEVER demonstrates insufficiency. Only exact conversions and explicit absence/exhaustion
 * may.
 */

import {
  createIngredientConversionService,
  quantitativeAnalysisAllowed,
  type IngredientConversionContext,
  type RegistryUnitLookup,
} from '../units';
import type { StockLocation } from './entries';

/** What one recipe ingredient asks for (`quantity` absent = presence only). */
export interface AvailabilityNeed {
  ingredient_id: string;
  quantity?: number;
  /** The recipe's unit (label or registry id — the conversion service resolves both). */
  unit?: string;
}

/** One active stock entry for the ingredient (`quantity` absent = presence only).
 *  `location` is the F1 entry location (fridge or pantry): the F1 parser always sets it,
 *  so only partial hand-built inputs may leave it unknown. */
export interface AvailabilityStockEntry {
  quantity?: number;
  unit?: string;
  location?: StockLocation;
}

/**
 * The availability mode (lot F2-C: which stock locations count as available): `all` is
 * the fridge and the pantry together (the previous behavior, still the default), while
 * `fridge` and `pantry` restrict the verdict to ONE functional view. The mode is a
 * caller decision (like the quantitative gate): the core only owns its pure rule.
 */
export type AvailabilityLocationMode = 'all' | StockLocation;

/**
 * The entries that count as available stock in a mode. `all` keeps everything; a
 * specific location keeps that location's entries — plus the entries whose location is
 * UNKNOWN (only partial hand-built inputs lack one): they can only help, never be
 * bounded, so excluding them could produce a false « absent » and a false « missing »
 * (the C2 invariant outranks a slightly overstated availability). Real F1 entries always
 * carry a location, so a specific mode stays exact on real data.
 */
export function stockEntriesForAvailabilityMode(
  entries: readonly AvailabilityStockEntry[],
  mode: AvailabilityLocationMode
): readonly AvailabilityStockEntry[] {
  if (mode === 'all') return entries;
  return entries.filter((entry) => entry.location === undefined || entry.location === mode);
}

/** One honest item-level verdict. */
export interface AvailabilityItemAssessment {
  ingredient_id: string;
  conclusion: 'confirmed' | 'estimated' | 'insufficient-demonstrated' | 'indeterminate';
  reason:
    | 'absent'
    | 'exhausted'
    | 'exact-sufficient'
    | 'estimated-sufficient'
    | 'exact-insufficient'
    | 'presence-confirmed'
    | 'need-without-quantity'
    | 'stock-without-quantity'
    | 'conversion-impossible'
    | 'estimated-insufficient'
    | 'quantitative-not-allowed';
  /** Need expressed in the units of the quantities it was compared against (when known). */
  convertedNeed?: number;
  /** Sum of the EXACT contributions only (confirmed_sum, chef rule § 7): the only sum
   *  allowed to prove an insufficiency. */
  exactSum?: number;
  /** Sum of the ESTIMATED contributions (estimated_sum): INDICATIVE — never a guaranteed
   *  bound, never used to prove an insufficiency (non-bornes rule). */
  estimatedSum?: number;
}

/** Aggregation of every non-optional need of one recipe: the honest worst item wins. */
export interface AvailabilityAssessment {
  conclusion: 'confirmed' | 'estimated' | 'insufficient-demonstrated' | 'indeterminate';
  items: AvailabilityItemAssessment[];
  confirmed: number;
  estimated: number;
  indeterminate: number;
  insufficient: number;
}

const isKnownQuantity = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** The honest sum of several stock entries expressed in ONE unit (lot F2-C, extracted
 *  from the item assessment — same rule, one home): every entry is converted into the
 *  target unit by the single ingredient-aware service, and the contributions are tracked
 *  SEPARATELY — only exact knowledge may demonstrate an insufficiency (non-bornes rule).
 *  `hasUnknown` = at least one presence-only entry (an amount that can only help, never
 *  be bounded); `hasImpossible` = at least one entry whose conversion is impossible.
 *  Compatible quantities add up (0.5 kg + 200 g = 700 g); two counted things never mix
 *  (the service answers `impossible`, nothing is invented). */
export function sumStockQuantities(
  entries: readonly AvailabilityStockEntry[],
  targetUnit: string | undefined,
  context: IngredientConversionContext,
  lookup: RegistryUnitLookup
): { exactSum: number; estimatedSum: number; hasUnknown: boolean; hasImpossible: boolean } {
  const service = createIngredientConversionService(lookup);
  let exactSum = 0;
  let estimatedSum = 0;
  let hasUnknown = false;
  let hasImpossible = false;
  for (const entry of entries) {
    if (!isKnownQuantity(entry.quantity)) {
      // A presence-only entry holds an unknown amount: it can only help, never be bounded.
      hasUnknown = true;
      continue;
    }
    const result = service.convertWithIngredient(entry.quantity, entry.unit ?? '', targetUnit ?? '', context);
    if (result.verdict === 'impossible') {
      hasImpossible = true;
      continue;
    }
    if (result.verdict === 'exact') exactSum += result.value;
    else estimatedSum += result.value;
  }
  return { exactSum, estimatedSum, hasUnknown, hasImpossible };
}

/** Assesses one need against the ingredient's active stock entries. */
export function assessAvailabilityItem(
  need: AvailabilityNeed,
  entries: readonly AvailabilityStockEntry[],
  options: {
    /** The ingredient's conversion context; null (or no reference unit) = presence only. */
    context: IngredientConversionContext | null;
    lookup: RegistryUnitLookup;
    /** The ingredient has entries that are all exhausted right now (explicit emptiness). */
    exhausted: boolean;
    /** Which stock locations count (default `all`: fridge + pantry together). */
    mode?: AvailabilityLocationMode;
  }
): AvailabilityItemAssessment {
  const quantitative = options.context !== null && quantitativeAnalysisAllowed(options.context);
  const mode = options.mode ?? 'all';
  // The mode narrows the stock FIRST: a presence in another location (pantry against a
  // fridge verdict) is not a presence in the requested view. Entries with an unknown
  // location are kept in every mode (they can only help, never demonstrate an absence).
  const available = stockEntriesForAvailabilityMode(entries, mode);
  // Explicit emptiness or absence is demonstrated, whatever the mode.
  if (available.length === 0) {
    return {
      ingredient_id: need.ingredient_id,
      conclusion: 'insufficient-demonstrated',
      reason: options.exhausted ? 'exhausted' : 'absent',
    };
  }
  // A presence-only need is satisfied by presence itself (nothing quantitative to check).
  if (!isKnownQuantity(need.quantity)) {
    return { ingredient_id: need.ingredient_id, conclusion: 'confirmed', reason: 'need-without-quantity' };
  }
  if (!quantitative) {
    return { ingredient_id: need.ingredient_id, conclusion: 'indeterminate', reason: 'quantitative-not-allowed' };
  }
  const context = options.context as IngredientConversionContext;
  const {
    exactSum: exactTotal,
    estimatedSum: estimatedTotal,
    hasUnknown: unknown,
    hasImpossible: impossible,
  } = sumStockQuantities(available, need.unit, context, options.lookup);
  // Coverage FIRST (asymmetry correction, chef GO 28/11): an impossible entry is a KNOWN
  // stock amount that cannot be converted into the need's unit — its real contribution is
  // unknown and can only ADD stock, never remove it. It therefore never invalidates a
  // coverage that exact (or marked-estimated) knowledge already proves; it only keeps
  // blocking any demonstrated insufficiency (non-bornes rule, C2 preserved).
  const needQuantity = need.quantity as number;
  if (exactTotal >= needQuantity) {
    return {
      ingredient_id: need.ingredient_id,
      conclusion: 'confirmed',
      reason: 'exact-sufficient',
      convertedNeed: needQuantity,
      exactSum: exactTotal,
      estimatedSum: 0,
    };
  }
  if (exactTotal + estimatedTotal >= needQuantity) {
    return {
      ingredient_id: need.ingredient_id,
      conclusion: 'estimated',
      reason: 'estimated-sufficient',
      convertedNeed: needQuantity,
      exactSum: exactTotal,
      estimatedSum: estimatedTotal,
    };
  }
  // Below the need: an impossible conversion (unknown contribution) is indeterminate
  // FIRST — it may cover the shortfall, so « missing » would be a lie (C2, chef-validated).
  if (impossible) {
    return { ingredient_id: need.ingredient_id, conclusion: 'indeterminate', reason: 'conversion-impossible' };
  }
  // An estimate — and an unknown amount — NEVER demonstrates insufficiency
  // (non-bornes rule): only exact totals below the need with nothing unknown may.
  if (unknown) {
    return { ingredient_id: need.ingredient_id, conclusion: 'indeterminate', reason: 'stock-without-quantity' };
  }
  if (estimatedTotal > 0) {
    return {
      ingredient_id: need.ingredient_id,
      conclusion: 'indeterminate',
      reason: 'estimated-insufficient',
      convertedNeed: needQuantity,
      exactSum: exactTotal,
      estimatedSum: estimatedTotal,
    };
  }
  return {
    ingredient_id: need.ingredient_id,
    conclusion: 'insufficient-demonstrated',
    reason: 'exact-insufficient',
    convertedNeed: needQuantity,
    exactSum: exactTotal,
    estimatedSum: 0,
  };
}

const RANK = { confirmed: 0, estimated: 1, indeterminate: 2, 'insufficient-demonstrated': 3 } as const;

/** Assesses every non-optional need of one recipe: the honest worst item conclusion wins.
 *  `mode` restricts the stock considered available (default `all`: fridge + pantry). */
export function assessAvailability(
  needs: readonly AvailabilityNeed[],
  stock: ReadonlyMap<string, readonly AvailabilityStockEntry[]>,
  exhausted: ReadonlySet<string>,
  contexts: ReadonlyMap<string, IngredientConversionContext>,
  lookup: RegistryUnitLookup,
  mode: AvailabilityLocationMode = 'all'
): AvailabilityAssessment {
  const items = needs.map((need) =>
    assessAvailabilityItem(need, stock.get(need.ingredient_id) ?? [], {
      context: contexts.get(need.ingredient_id) ?? null,
      lookup,
      exhausted: exhausted.has(need.ingredient_id),
      mode,
    })
  );
  const assessment: AvailabilityAssessment = {
    conclusion: 'confirmed',
    items,
    confirmed: 0,
    estimated: 0,
    indeterminate: 0,
    insufficient: 0,
  };
  for (const item of items) {
    assessment[item.conclusion === 'insufficient-demonstrated' ? 'insufficient' : item.conclusion]++;
    if (RANK[item.conclusion] > RANK[assessment.conclusion]) assessment.conclusion = item.conclusion;
  }
  return assessment;
}
