/**
 * Target registry model (chef review 26/11, § A–B of `lot-F2-registre-cible-revue-2026-11-26.html`,
 * corrected by the consolidated framework § 11.16) — PURE TypeScript:
 *
 * - `unit_dimensions`: id (`DIM_…`, generated at application, never pre-written), `code`
 *   (`MASS`/`VOLUME`), `base_unit_id` → units.id (two-pass init: created absent, completed
 *   once the base units exist — the circular dependency units ↔ dimensions is broken by
 *   PASSES, never by a loop), `is_active`; NO count dimension (counted units carry none).
 * - `units`: id (`UNT_…`, generated at application), `code` (English, stable), `symbol`
 *   (nullable — TRUE symbols only, never a commercial description), `dimension_id`
 *   (nullable — counted units carry none), `base_factor` (nullable — spoons until
 *   declared, never invented), `is_active`.
 * - NO `unit_aliases` (table and seed removed): runtime resolution of the written forms
 *   covers id, code (case/spacing-insensitive `unitLookupKey`), symbol and the localized
 *   NAMES read from the global i18n engine — an index derived at runtime, nothing persisted.
 *
 * Integrity (C3, re-checked here): unique ids, unique codes, positive finite factors, the
 * base unit of a dimension carries factor 1 and the dimension's `base_unit_id` references
 * an EXISTING unit (checked once both passes are applied). Malformed data is REJECTED,
 * never repaired.
 */

import { UNIT_ID_PATTERN, unitLookupKey, type UnitInfo, type UnitKind } from './info';
import { TARGET_DIMENSION_CODES, type TargetDimensionCode } from './unitCorrespondence';
import { createMemoryRegistry, type RegistryUnitAlias, type RegistryUnitLookup, type UnitRecord } from './registry';
import { registryRecordOf } from './info';

/** Functional code of a unit or dimension: uppercase English, digits and underscores. */
export const TARGET_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** One dimension of the target registry. */
export interface TargetDimension {
  id: string;
  code: TargetDimensionCode;
  /** Id of the dimension's base unit — ABSENT during pass 1 (two-pass init), set in pass 2. */
  base_unit_id?: string;
  is_active: boolean;
}

/** One unit of the target registry. */
export interface TargetUnit {
  id: string;
  code: string;
  /** True symbol only (kg, g, L, ml, cl, dl) — null when none (names carry the rest). */
  symbol?: string | null;
  /** Absent/null for counted/commercial units (no COUNT dimension). */
  dimension_id?: string | null;
  /** Exact factor to the dimension base; null when not established (never invented). */
  base_factor?: number | null;
  is_active: boolean;
}

export interface TargetRegistry {
  dimensions: readonly TargetDimension[];
  units: readonly TargetUnit[];
}

const isBlank = (v: unknown) => typeof v !== 'string' || v.trim() === '';

/** Parses one stored dimension; null = rejected (malformed is never repaired).
 *  Deletion markers are left out (like every shared-collection reader). */
export function parseStoredTargetDimension(raw: unknown): TargetDimension | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.deleted === true) return null;
  if (isBlank(r.id) || !UNIT_ID_PATTERN.test(String(r.id))) return null;
  const code = r.code;
  if (code !== 'MASS' && code !== 'VOLUME') return null;
  const base = r.base_unit_id;
  if (base !== undefined && base !== null) {
    if (typeof base !== 'string' || !UNIT_ID_PATTERN.test(base)) return null;
  }
  return {
    id: String(r.id),
    code,
    ...(base ? { base_unit_id: String(base) } : {}),
    is_active: r.is_active !== false,
  };
}

/** Parses one stored unit; null = rejected (malformed is never repaired). */
/** Parses one stored unit; null = rejected (malformed is never repaired). Deletion
 *  markers are left out (like every shared-collection reader). */
export function parseStoredTargetUnit(raw: unknown): TargetUnit | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.deleted === true) return null;
  if (isBlank(r.id) || !UNIT_ID_PATTERN.test(String(r.id))) return null;
  if (typeof r.code !== 'string' || !TARGET_CODE_PATTERN.test(r.code)) return null;
  const symbol = r.symbol;
  if (symbol !== undefined && symbol !== null) {
    if (typeof symbol !== 'string' || symbol.trim() === '' || symbol.trim() !== symbol) return null;
  }
  const dimension = r.dimension_id;
  if (dimension !== undefined && dimension !== null) {
    if (typeof dimension !== 'string' || !UNIT_ID_PATTERN.test(dimension)) return null;
  }
  const factor = r.base_factor;
  if (factor !== undefined && factor !== null) {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return null;
  }
  return {
    id: String(r.id),
    code: r.code,
    ...(symbol ? { symbol: String(symbol) } : {}),
    ...(dimension ? { dimension_id: String(dimension) } : {}),
    ...(typeof factor === 'number' ? { base_factor: factor } : {}),
    is_active: r.is_active !== false,
  };
}

export type TargetRegistryProblem =
  | 'duplicate-id'
  | 'duplicate-code'
  | 'code-invalid'
  | 'dimension-code-invalid'
  | 'unknown-dimension'
  | 'base-factor-missing-on-base-unit'
  | 'base-unit-factor-not-1'
  | 'base-unit-missing-dimension'
  | 'base-unit-missing-dimension-link'
  | 'dimension-without-base-factor';

/**
 * Integrity of the WHOLE registry (C3, over the two passes applied): unique ids and codes,
 * every referenced dimension exists, the dimension's base unit exists, carries the
 * dimension, factor exactly 1 and the dimension declares it; a dimensioned unit carries a
 * factor unless it is explicitly pending (a factorless DIMENSIONED unit is allowed only
 * as the documented pending case — spoons — which the caller identifies by code). The
 * base-unit chain (dimension.base_unit_id) must be complete and coherent.
 */
export function validateTargetRegistry(
  units: readonly TargetUnit[],
  dimensions: readonly TargetDimension[]
): TargetRegistryProblem[] {
  const problems: TargetRegistryProblem[] = [];
  const unitIds = new Map<string, TargetUnit>();
  const codes = new Set<string>();
  for (const u of units) {
    if (unitIds.has(u.id)) problems.push('duplicate-id');
    unitIds.set(u.id, u);
    if (codes.has(u.code)) problems.push('duplicate-code');
    codes.add(u.code);
    if (!TARGET_CODE_PATTERN.test(u.code)) problems.push('code-invalid');
  }
  const dimensionIds = new Set(dimensions.map((d) => d.id));
  const dimensionCodes = new Set(dimensions.map((d) => d.code));
  if (dimensionCodes.size !== dimensions.length) problems.push('duplicate-code');
  for (const d of dimensions) {
    if (!TARGET_DIMENSION_CODES.includes(d.code)) problems.push('dimension-code-invalid');
    if (d.base_unit_id === undefined) continue; // pass 1: base not linked yet
    const base = unitIds.get(d.base_unit_id);
    if (!base) {
      problems.push('base-unit-missing-dimension-link');
      continue;
    }
    if (base.dimension_id !== d.id) problems.push('base-unit-missing-dimension');
    if (base.base_factor !== 1) problems.push('base-unit-factor-not-1');
  }
  for (const u of units) {
    if (!u.dimension_id) {
      // A counted unit carries NO dimension and NO factor — never a count dimension.
      if (u.base_factor !== undefined && u.base_factor !== null) problems.push('dimension-without-base-factor');
      continue;
    }
    if (!dimensionIds.has(u.dimension_id)) problems.push('unknown-dimension');
    if (u.base_factor === undefined || u.base_factor === null) continue; // documented pending case
    if (!(u.base_factor > 0)) problems.push('dimension-without-base-factor');
  }
  return [...new Set(problems)];
}

/**
 * Runtime resolution tokens of one target unit — DERIVED at runtime, nothing persisted
 * (no alias mechanism): the normalized id, the code (case-insensitive: `PIECE` resolves
 * `piece`), and the symbol when present. The localized NAMES come from the global i18n
 * engine and are injected by the caller (translation rows keyed by the unit id).
 */
export function baseTokensOf(unit: TargetUnit): string[] {
  const tokens = [unit.id, unitLookupKey(unit.id), unit.code, unitLookupKey(unit.code)];
  if (unit.symbol) tokens.push(unit.symbol, unitLookupKey(unit.symbol));
  return [...new Set(tokens)];
}

/** Array readers for the shared collections: malformed documents are left out
 *  (validation, never repair). */
export const parseStoredTargetUnits = (list: readonly unknown[]): TargetUnit[] =>
  list.flatMap((raw) => {
    const parsed = parseStoredTargetUnit(raw);
    return parsed ? [parsed] : [];
  });

export const parseStoredTargetDimensions = (list: readonly unknown[]): TargetDimension[] =>
  list.flatMap((raw) => {
    const parsed = parseStoredTargetDimension(raw);
    return parsed ? [parsed] : [];
  });

/**
 * Runtime reading view of one target unit (the application store composes it with the
 * global i18n engine): kind derived from the dimension code (MASS→mass, VOLUME→volume,
 * no dimension → count — never a persisted kind); the factor travels unchanged; the
 * LABEL is EMPTY — the name comes from the i18n engine, never from a legacy field.
 */
export function targetUnitRuntime(unit: TargetUnit, dimension: TargetDimension | undefined): UnitInfo {
  const code = dimension?.code;
  const kind: UnitKind = code === 'MASS' ? 'mass' : code === 'VOLUME' ? 'volume' : 'count';
  return {
    id: unit.id,
    label: '',
    kind,
    description_fr: '',
    description_derja: '',
    description_ar: '',
    ...(code ? { dimension: code === 'MASS' ? 'mass' : 'volume' } : {}),
    ...(typeof unit.base_factor === 'number' ? { factor_to_base: unit.base_factor } : {}),
    active: unit.is_active !== false,
  };
}

/**
 * The RUNTIME lookup of a migrated registry (chef arbitrage 29/11 — the unit identities of
 * business data are the central registry's technical `UNT_…` ids):
 *
 * - the TARGET records are the lookup: every written form (technical id, functional CODE,
 *   symbol, and each localized name) resolves to the target `UNT_…` record;
 * - the derived seed NEVER shadows a target unit: its records and written-form aliases are
 *   kept ONLY for units (and tokens) the target registry does not carry — a cold start
 *   (registry not yet materialized) or a built-in removed by the admin. A token the target
 *   registry covers can therefore never silently resolve to a seed id;
 * - the label tokens come from the caller's name resolver (translation rows keyed by the
 *   unit id) — never embedded, never a legacy field.
 */
export function composeRuntimeLookup(
  seed: {
    units: readonly { record: UnitRecord; label: string }[];
    aliases: readonly { alias: string; unitId: string }[];
  },
  targetUnits: readonly TargetUnit[],
  targetDimensions: readonly TargetDimension[],
  nameOf: (unitId: string, language: string) => string
): RegistryUnitLookup {
  const views = targetUnits.filter((u) => u.is_active !== false);
  const targetRecords = views.map((u) =>
    targetUnitRuntime(
      u,
      targetDimensions.find((d) => d.id === u.dimension_id)
    )
  );
  const targetIds = new Set(targetRecords.map((r) => r.id));

  // Target aliases: id, CODE, symbol and every localized name of every active target unit.
  const LANGUAGES = ['fr', 'derja', 'ar', 'derja_ar'];
  const targetAliases: RegistryUnitAlias[] = [];
  const targetTokens = new Set<string>();
  for (const unit of views) {
    const tokens = new Set<string>([unitLookupKey(unit.id), unitLookupKey(unit.code)]);
    if (unit.symbol) tokens.add(unitLookupKey(unit.symbol));
    for (const language of LANGUAGES) {
      const name = nameOf(unit.id, language);
      if (name && name.trim() !== '') tokens.add(unitLookupKey(name));
    }
    for (const token of tokens) {
      targetTokens.add(token);
      targetAliases.push({ alias: token, unitId: unit.id });
    }
  }

  // Seed: a built-in is dropped ENTIRELY as soon as the target registry covers any of its
  // tokens (its id, its label, or one of its seed aliases) — a covered unit keeps NO seed
  // twin record, so `byId` can never silently answer with a seed identity. What survives
  // serves only the units the target registry does not carry (cold start, admin removal).
  const seedUnitTokens = new Map<string, Set<string>>();
  for (const entry of seed.units) {
    seedUnitTokens.set(entry.record.id, new Set([unitLookupKey(entry.record.id), unitLookupKey(entry.label)]));
  }
  for (const alias of seed.aliases) seedUnitTokens.get(alias.unitId)?.add(unitLookupKey(alias.alias));
  const droppedSeedIds = new Set(
    [...seedUnitTokens].filter(([, tokens]) => [...tokens].some((t) => targetTokens.has(t))).map(([id]) => id)
  );
  const seedRecords = seed.units
    .map((entry) => entry.record)
    .filter((record) => !targetIds.has(record.id) && !droppedSeedIds.has(record.id));
  const seedAliases = seed.aliases.filter(
    (a) => !droppedSeedIds.has(a.unitId) && !targetTokens.has(unitLookupKey(a.alias))
  );

  return createMemoryRegistry(
    [...targetRecords.map(registryRecordOf), ...seedRecords],
    [...targetAliases, ...seedAliases]
  );
}
