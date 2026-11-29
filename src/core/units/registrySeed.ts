/**
 * The registry seed, DERIVED from what the code already knows (lot F2-L2-a, M1 — chef
 * arbitrage: materialize the existing units, aliases and factors; never invent a business
 * value). Single sources, re-read here, never redeclared:
 * - the exact factor tables of `units.ts` (`MASS`/`VOLUME`) → standard units and aliases;
 * - `BUILTIN_UNIT_OPTIONS` (`info.ts`) → the labels every app knows;
 * - the built-in catalog (`initialIngredients`) → the purchase-unit labels actually in use.
 *
 * Classification (chef correction validated before GO — three classes, never merged):
 * - mass (base g) and volume (base ml): exact factor to the base for every established
 *   factor; **a spoon (c.à.s, c.à.c) is a volume unit whose standard factor is NOT
 *   established in the code** — it is seeded in the volume dimension WITHOUT a factor
 *   (the standard conversion stays unavailable until the super admin declares it, and the
 *   mass conversion is always ingredient-specific, never derived from the volume nature);
 * - counted / commercial units: no dimension, no standard factor;
 * - the ambiguous label « c.à.s / L » is NOT a unit (presence only, until a manual
 *   determination — chef arbitrage).
 *
 * Unit identity policy (deterministic derivation, no invention): within one family,
 * factor keys sharing the same factor are ONE unit — the canonical id is the shortest key
 * (ties broken lexicographically), the other spellings become aliases; every distinct
 * label in use becomes its own unit (never merged by coincidence of factors —
 * materialization, not consolidation). The whole seed passes `validateUnitRegistry` by
 * construction (integrity C3 checked by tests, not by hope).
 */

import { initialIngredients } from '../catalog/seed/initialIngredients';
import { BUILTIN_UNIT_OPTIONS, unitIdFromLabel, unitLookupKey } from './info';
import { MASS, VOLUME, parseMeasure } from './units';
import { createMemoryRegistry } from './registry';
import type { RegistryUnitAlias, RegistryUnitLookup, UnitDimension, UnitRecord } from './registry';

/** Standard spoon volumes, established by the chef's D3 arbitrage (28/11/2026): a spoon is
 *  a VOLUME unit with a standard metric factor — initial configuration, editable in the
 *  backoffice like every registry unit. This makes spoon↔ml/L conversions work universally
 *  (same dimension, exact standard leg); it is NEVER a universal MASS conversion: the
 *  per-ingredient mass values (7.5 g/c.à.s of flour…) live in `ingredient_units` rows,
 *  declared per ingredient with their own accuracy (D3, estimated). */
const VOLUME_STANDARD_FACTORS: Readonly<Record<string, number>> = { 'c.à.s': 15, 'c.à.c': 5 };

/** Counted units used ONLY as recipe-line written forms (not purchase units): seeded as
 *  counted units without any factor (D5 N4 arbitrage — « jaunes (jaune d'œuf) »). */
const RECIPE_FORM_COUNTED_UNITS: readonly string[] = ['jaune'];

/** Written-form variants resolved as aliases of an existing unit (D5 N3 — singular
 *  « gousse » against the seeded « gousses »): label variants, never new factors. */
const WRITTEN_FORM_ALIASES: readonly { alias: string; unitLabel: string }[] = [
  { alias: 'gousse', unitLabel: 'gousses' },
  { alias: 'pièces', unitLabel: 'pièce' },
  { alias: 'jaunes', unitLabel: 'jaune' },
];

/** One unit of the seed: the registry record plus its display label (the alias base). */
export interface UnitSeedEntry {
  record: UnitRecord;
  label: string;
}

export interface UnitRegistrySeed {
  dimensions: readonly { id: UnitDimension }[];
  units: readonly UnitSeedEntry[];
  aliases: readonly RegistryUnitAlias[];
}

/** Whether a unit id already exists in the accumulated seed (dedup guard for the D5 additions). */
const knownIdSet = (units: readonly UnitSeedEntry[], id: string): boolean =>
  units.some((u) => u.record.id === id);

/** Canonical id of a factor group: the shortest key, ties broken lexicographically. */
const canonicalOf = (keys: readonly string[]): string =>
  [...keys].sort((a, b) => a.length - b.length || a.localeCompare(b))[0] as string;

/** Derives one family's units and aliases from its factor table. */
const deriveFamily = (
  factors: Record<string, number>,
  dimension: UnitDimension
): { units: UnitSeedEntry[]; aliases: RegistryUnitAlias[] } => {
  const groups = new Map<number, string[]>();
  for (const [key, factor] of Object.entries(factors)) {
    const keys = groups.get(factor) ?? [];
    keys.push(key);
    groups.set(factor, keys);
  }
  const units: UnitSeedEntry[] = [];
  const aliases: RegistryUnitAlias[] = [];
  for (const [factor, keys] of groups) {
    const canonical = canonicalOf(keys);
    const label = canonical === 'l' ? 'L' : canonical; // the built-in label is written « L »
    const id = unitIdFromLabel(label);
    units.push({ record: { id, dimension, factorToBase: factor, active: true }, label });
    for (const key of keys) {
      if (key !== canonical && unitLookupKey(key) !== unitLookupKey(label)) {
        aliases.push({ alias: key, unitId: id });
      }
    }
  }
  return { units, aliases };
};

/** A seed unit for a label the code already knows, or null when no unit may exist: the
 *  ambiguous « c.à.s / L » (never a unit) or a label without a usable slug (never
 *  invented). Mass/volume labels whose factors come from the tables resolve through the
 *  existing units — the caller deduplicates them into aliases. */
const deriveLabelUnit = (label: string): UnitSeedEntry | null => {
  const id = unitIdFromLabel(label);
  if (!id) return null;
  // A spoon IS a volume unit with a STANDARD factor (D3 arbitrage): exact volume leg to ml.
  if (label in VOLUME_STANDARD_FACTORS) {
    return { record: { id, dimension: 'volume', factorToBase: VOLUME_STANDARD_FACTORS[label], active: true }, label };
  }
  // A recipe-form counted unit (D5 N4): a counted thing, never a factor.
  if (RECIPE_FORM_COUNTED_UNITS.includes(label)) {
    return { record: { id, active: true }, label };
  }
  const measure = parseMeasure(label);
  if (!measure) return null; // « c.à.s / L »: presence only (chef arbitrage)
  if (measure.kind === 'count') return { record: { id, active: true }, label };
  return {
    record: { id, dimension: measure.kind, factorToBase: measure.amount, active: true },
    label,
  };
};

/**
 * The derived seed: deterministic (same code, same seed), integrity-checked by tests
 * (`validateUnitRegistry` passes with zero problems).
 */
export function deriveUnitRegistrySeed(): UnitRegistrySeed {
  const mass = deriveFamily(MASS, 'mass');
  const volume = deriveFamily(VOLUME, 'volume');
  const units = [...mass.units, ...volume.units];
  const aliases = [...mass.aliases, ...volume.aliases];
  const knownIds = new Set(units.map((unit) => unit.record.id));
  const knownLabels = new Set(units.map((unit) => unitLookupKey(unit.label)));
  const push = (entry: UnitSeedEntry | null) => {
    if (!entry) return;
    if (!knownIds.has(entry.record.id)) {
      units.push(entry);
      knownIds.add(entry.record.id);
    }
    // Every written form in use resolves through the alias map: the label is an alias of
    // its unit unless the written form IS the id (the id lookup already covers it).
    const labelKey = unitLookupKey(entry.label);
    if (labelKey === unitLookupKey(entry.record.id) || knownLabels.has(labelKey)) return;
    aliases.push({ alias: entry.label, unitId: entry.record.id });
    knownLabels.add(labelKey);
  };
  for (const option of BUILTIN_UNIT_OPTIONS) push(deriveLabelUnit(option.label));
  const seen = new Set<string>();
  for (const ingredient of initialIngredients) {
    // The written form is the historical label (preserved verbatim by M2 v2); the id field
    // may hold the slug or null — the label is what the registry seed materializes.
    const label =
      (ingredient as { default_purchase_unit_legacy_label?: string }).default_purchase_unit_legacy_label ??
      (ingredient as { default_purchase_unit_id?: string | null }).default_purchase_unit_id ??
      '';
    if (!label || seen.has(label)) continue;
    seen.add(label);
    push(deriveLabelUnit(label));
  }
  // D5 N3/N4 (after the builtins so the target units exist): « jaune » joins the registry
  // as a counted unit (no factor), « gousse » resolves as an alias of « gousses ».
  for (const label of RECIPE_FORM_COUNTED_UNITS) {
    const id = unitIdFromLabel(label);
    if (id && !knownIdSet(units, id)) units.push({ record: { id, active: true }, label });
  }
  for (const { alias, unitLabel } of WRITTEN_FORM_ALIASES) {
    const targetId = unitIdFromLabel(unitLabel);
    if (targetId && knownIdSet(units, targetId)) aliases.push({ alias, unitId: targetId });
  }
  return {
    dimensions: [{ id: 'mass' as UnitDimension }, { id: 'volume' as UnitDimension }],
    units,
    aliases,
  };
}

/**
 * The seed as a live lookup (memoized): the deterministic derivation of the code's own
 * tables, materialized by M1 into the central registry — the registry ids of the seed ARE
 * the ids M1 writes, so resolving against the seed resolves against the registry for every
 * label the code knows. Custom super-admin units added after M1 resolve through the live
 * registry at the storage boundaries (lot F2-L2-c); until then they resolve to null
 * (nothing is invented). */
let seedLookup: RegistryUnitLookup | null = null;
export function seedUnitLookup(): RegistryUnitLookup {
  if (!seedLookup) {
    const seed = deriveUnitRegistrySeed();
    seedLookup = createMemoryRegistry(
      seed.units.map((entry) => entry.record),
      seed.aliases
    );
  }
  return seedLookup;
}

/** Display label of a unit value: the label of the registry unit when the value is a
 *  known id (the id is a slug, the label is the written form the app shows), the value
 *  itself otherwise (already a label or unresolved). Seed-based, pure. */
export function unitDisplayLabel(value: string | null | undefined): string {
  if (!value) return '';
  const unit = seedUnitLookup().byId(value);
  if (!unit) return value;
  const seed = deriveUnitRegistrySeed();
  return seed.units.find((entry) => entry.record.id === unit.id)?.label ?? value;
}
