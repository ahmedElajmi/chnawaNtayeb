import type { Versioned } from '../sync';
import type { UnitRecord } from './registry';
import { parseMeasure } from './units';

/** What a unit measures: a mass (g, kg…), a volume (ml, l…), a counted thing ("pièce",
 *  "botte"…) or something that cannot be classified ("c.à.s / bol"). */
export type UnitKind = 'mass' | 'volume' | 'count' | 'other';

/** Every kind a unit may have, in display order (mass and volume first: they convert). */
export const UNIT_KINDS: readonly UnitKind[] = ['mass', 'volume', 'count', 'other'];

/** Physical dimensions of the central unit registry (lot F2-L2-a, chef correction: two
 *  standard dimensions only — counted/commercial units carry NO dimension and are never
 *  merged into a "count" dimension). Owned here (unit concepts); `registry.ts` re-exports. */
export type UnitDimension = 'mass' | 'volume';
export const UNIT_DIMENSIONS: readonly UnitDimension[] = ['mass', 'volume'];

const KIND_ORDER: Record<UnitKind, number> = { mass: 0, volume: 1, count: 2, other: 3 };

/**
 * The kind of a unit label, read like the matching engine does ("kg" → mass, "ml" → volume,
 * "botte" → counted, "c.à.s / bol" → other).
 */
export const inferUnitKind = (label: string): UnitKind => parseMeasure(label)?.kind ?? 'other';

/** Options sorted by kind (mass and volume first: they convert) then label. */
const compareOptions = (a: { label: string; kind: UnitKind }, b: { label: string; kind: UnitKind }) =>
  KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || unitLookupKey(a.label).localeCompare(unitLookupKey(b.label));

/**
 * A unit label explained for the visitors ("c.à.s" → "Cuillère à soupe (environ 15 ml)"),
 * managed by the super admin in the backoffice (shared `units` collection, followed like the
 * catalog). Its description is a localized field (`description_<language>`, read with
 * localizedField): French is the reference, derja and Arabic are always stored (possibly empty),
 * derja in Arabic letters is optional. The kind tells what the unit measures (mass and volume
 * convert inside their family, counted and other units stay fixed). The front office shows the
 * description only for the units configured here: no description is ever written in the code.
 */
export interface UnitInfo extends Versioned {
  /** Unit label exactly as written on ingredients and items (e.g. "kg", "c.à.s") */
  label: string;
  /** What the unit measures (mass, volume, count or other) */
  kind: UnitKind;
  description_fr: string;
  description_derja: string;
  description_ar: string;
  description_derja_ar?: string;
  /** --- Central registry fields (lot F2-L2-a, chef correction: three classes, never merged). --- */
  /** Physical dimension; ABSENT for counted/commercial units (never a "count" dimension). */
  dimension?: UnitDimension;
  /** Exact factor to the dimension base (g or ml); the base unit itself is 1. Absent when no
   *  standard factor is established (a spoon until the super admin declares it) — never invented. */
  factor_to_base?: number;
  /** False = deactivated (C4: referenced units are never deleted — kept for history, ids
   *  immutable, not proposed for new configurations). */
  active?: boolean;
}

/** Allowed characters of a unit id (also checked by the database rules). Upper AND lower
 *  case: the historical ids are slugs (`kg`), the target-registry ids are prefixed
 *  generated identities (`UNT_…`, `DIM_…` — chef framework 26/11). */
export const UNIT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Lookup key of a unit label or id: case, spacing and trim are ignored ("KG" = "kg"). */
export const unitLookupKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

const lookupKey = unitLookupKey;

/**
 * The registry record of a persisted unit (CT-A2 shape): the mapping is explicit, the
 * contract types never leak into the persistence fields. `active` defaults to true; a
 * deactivation travels as an explicit false.
 */
export function registryRecordOf(unit: UnitInfo): UnitRecord {
  return {
    id: unit.id,
    ...(unit.dimension ? { dimension: unit.dimension } : {}),
    ...(unit.factor_to_base !== undefined ? { factorToBase: unit.factor_to_base } : {}),
    active: unit.active !== false,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Builds the id of a unit from its label (slugified, trimmed): accents are dropped and every
 * other character becomes "-" ("c.à.s" → "c-a-s", "100 g" → "100-g"). Empty when nothing usable
 * remains; the caller then asks for an id.
 */
export function unitIdFromLabel(label: string): string {
  const slug = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return UNIT_ID_PATTERN.test(slug) ? slug : '';
}

/**
 * A unit description read from outside (database, device copy): id, label and French
 * description are required; the kind is required on new documents and inferred from the
 * label for the older ones (written before kinds existed); deletion markers are left out.
 */
export function parseStoredUnitInfo(raw: unknown): UnitInfo | null {
  if (!isObject(raw) || typeof raw.id !== 'string' || !UNIT_ID_PATTERN.test(raw.id)) return null;
  if (raw.deleted === true) return null;
  const label = text(raw.label).trim();
  if (!label) return null;
  // French description: required on the WRITE path (backoffice validation), tolerated
  // empty on reads since the registry evolution (lot F2-L2-a): a unit may exist for the
  // conversion without being described yet — the front office shows nothing, never a
  // default text written in the code.
  const description_fr = text(raw.description_fr).trim();
  const kind = (UNIT_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as UnitKind) : inferUnitKind(label);
  // Registry fields (lot F2-L2-a): absent on the legacy UnitInfo documents — defaults are
  // the legacy behavior (no dimension, no factor, active). An inconsistent factor (without
  // a dimension, or not positive finite) makes the whole document invalid: dropped, never
  // silently repaired (C3 integrity).
  const dimension = (UNIT_DIMENSIONS as readonly unknown[]).includes(raw.dimension)
    ? (raw.dimension as UnitDimension)
    : undefined;
  if (raw.dimension !== undefined && dimension === undefined) return null;
  let factor_to_base: number | undefined;
  if (raw.factor_to_base !== undefined) {
    if (dimension === undefined) return null;
    if (typeof raw.factor_to_base !== 'number' || !Number.isFinite(raw.factor_to_base) || raw.factor_to_base <= 0)
      return null;
    factor_to_base = raw.factor_to_base;
  }
  const active = raw.active === undefined ? true : raw.active === true;
  const unit: UnitInfo = {
    id: raw.id,
    label,
    kind,
    description_fr,
    description_derja: text(raw.description_derja),
    description_ar: text(raw.description_ar),
    ...(active !== true ? { active: false } : {}),
    ...(dimension ? { dimension } : {}),
    ...(factor_to_base !== undefined ? { factor_to_base } : {}),
  };
  if (text(raw.description_derja_ar).trim()) unit.description_derja_ar = text(raw.description_derja_ar);
  if (typeof raw.revision === 'number') unit.revision = raw.revision;
  return unit;
}

/** Unit descriptions from outside, invalid ones left out. */
export const parseStoredUnitInfos = (list: readonly unknown[]): UnitInfo[] =>
  list.flatMap((raw) => {
    const unit = parseStoredUnitInfo(raw);
    return unit ? [unit] : [];
  });

/**
 * The unit labels every app knows, even before the super admin describes any unit: they are
 * the common units proposed while a quantity is typed and the options offered while the
 * registry is still empty. Unit labels are data (not interface text): this constant belongs
 * to the domain, next to the measure families of `units.ts`.
 */
export const BUILTIN_UNIT_OPTIONS: Array<{ label: string; kind: UnitKind }> = [
  'g',
  'kg',
  'ml',
  'cl',
  'L',
  'pièce',
  'c.à.s',
  'c.à.c',
  'pincée',
  'gousses',
  'botte',
  'boîte',
  'sachet',
  'paquet',
  'tranche',
  'feuilles',
  'verre',
]
  .map((label) => ({ label, kind: inferUnitKind(label) }))
  .sort(compareOptions);

/** The unit options of a registry, sorted by kind (mass and volume first: they convert) then label. */
export const unitOptionsFromInfos = (infos: readonly UnitInfo[]): Array<{ label: string; kind: UnitKind }> =>
  infos
    .filter((u) => !u.deleted)
    .map((u) => ({
      label: u.label,
      kind: (UNIT_KINDS as readonly unknown[]).includes(u.kind) ? u.kind : inferUnitKind(u.label),
    }))
    .sort(compareOptions);

/**
 * Index of the unit descriptions by label and id (case/trim-insensitive): the front office
 * asks it for the unit written on an ingredient or an item.
 */
export function unitDescriptionIndex(units: readonly UnitInfo[]): ReadonlyMap<string, UnitInfo> {
  const index = new Map<string, UnitInfo>();
  for (const unit of units) {
    index.set(lookupKey(unit.label), unit);
    index.set(lookupKey(unit.id), unit);
  }
  return index;
}

export type UnitInfoProblem =
  | 'id-invalid'
  | 'label-required'
  | 'label-taken'
  | 'description-required'
  | 'kind-invalid'
  | 'dimension-invalid'
  | 'factor-without-dimension'
  | 'factor-not-positive-finite';

export interface UnitInfoError {
  field: 'id' | 'label' | 'description' | 'kind' | 'dimension' | 'factor';
  problem: UnitInfoProblem;
}

/**
 * Checks a unit description before it is saved, against the others: id, label, kind and
 * French description required, label (or id) not already described. Lookup keys are compared,
 * so "kg " and "KG" are the same label.
 */
export function validateUnitInfo(candidate: UnitInfo, all: readonly UnitInfo[]): UnitInfoError[] {
  const errors: UnitInfoError[] = [];
  if (!UNIT_ID_PATTERN.test(candidate.id)) errors.push({ field: 'id', problem: 'id-invalid' });
  if (!candidate.label.trim()) errors.push({ field: 'label', problem: 'label-required' });
  if (!(UNIT_KINDS as readonly unknown[]).includes(candidate.kind))
    errors.push({ field: 'kind', problem: 'kind-invalid' });
  if (!candidate.description_fr.trim()) errors.push({ field: 'description', problem: 'description-required' });
  if (candidate.dimension !== undefined && !(UNIT_DIMENSIONS as readonly unknown[]).includes(candidate.dimension))
    errors.push({ field: 'dimension', problem: 'dimension-invalid' });
  if (candidate.factor_to_base !== undefined) {
    if (candidate.dimension === undefined) errors.push({ field: 'factor', problem: 'factor-without-dimension' });
    else if (!(Number.isFinite(candidate.factor_to_base) && candidate.factor_to_base > 0))
      errors.push({ field: 'factor', problem: 'factor-not-positive-finite' });
  }
  const key = lookupKey(candidate.label || candidate.id);
  const others = all.filter((u) => u.id !== candidate.id && !u.deleted);
  if (key && others.some((u) => lookupKey(u.label) === key || lookupKey(u.id) === key))
    errors.push({ field: 'label', problem: 'label-taken' });
  return errors;
}
