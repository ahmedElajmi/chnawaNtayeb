/**
 * Conversion verdicts (lot F2-L1, evolution `conversions-disponibilite`): how a recipe
 * requirement compares with what the fridge holds when the two units differ.
 *
 * Semantics — F2 dossier § 3 and V12 § 11 (transferred verbatim in
 * `moteur-matching/analyses/v12-partie-4-moteur.md`), nothing invented here:
 * - **exact**: same family (mass g/kg/gr, volume ml/cl/dl/l) or the very same counted
 *   thing, including variant units carrying their amount in brackets (« boîte (400 g) »
 *   ↔ 400 g — V12 § 11 "conversions exactes de variante", already parsed by
 *   `parseMeasure`). The value is the required quantity expressed in the available unit.
 * - **approximate**: a density-based conversion (density declared per ingredient,
 *   always marked) — **reserved**: never produced by this lot (the densities are the
 *   chef's supply, phase 5c.3). The case exists in the type so the engine and the UI
 *   can already carry a marked approximation without any silent upgrade later.
 * - **impossible**: units that never mix (different families, two different counted
 *   things — « pièce » ↔ « botte »), or units that cannot be compared at all
 *   (« c.à.s » ↔ grammes without a declared density, « pièce » ↔ mass without a
 *   declared average weight: no standard weight is ever assumed — V12 § 11). The
 *   reason code is explicit; the interface translates it, nothing is silent.
 *
 * The verdicts read the unit **text** (`parseMeasure`), never the registry's display
 * kind: `UnitInfo.kind` is derived from the same parse (`inferUnitKind`), so no drift
 * is possible, and the registry stays a write-time guard (`info.ts`). Quantities:
 * non-finite values are `impossible` (`invalid-quantity`, mirroring `convertQuantity`'s
 * existing guard); zero and negative quantities are converted mechanically — no rule
 * is invented here, their validity belongs to the validators (`validateRecipe`,
 * `validateEntry`, which rejects non-positive entry quantities). Rounding is
 * `convertQuantity`'s existing 3-decimal rule, unchanged.
 */

import { parseMeasure, relateUnits, convertQuantities, type UnitRelation } from './units';

export type ConversionVerdict = 'exact' | 'approximate' | 'impossible';

/** Why a conversion is impossible (translated by the interface, never a display text). */
export type ImpossibleReason = 'incompatible-units' | 'unknown-unit' | 'invalid-quantity';

export type ConversionResult =
  | {
      /** Convertible with no uncertainty: `value` = required quantity in the available unit. */
      verdict: 'exact';
      value: number;
    }
  | {
      /** Units that never mix, or not comparable at all; `reason` explains which. */
      verdict: 'impossible';
      reason: ImpossibleReason;
    }
  | {
      /** RESERVED — density conversion, always marked. Never produced in lot F2-L1
       *  (no declared densities yet, phase 5c.3): the exhaustive test sweep proves it. */
      verdict: 'approximate';
      reason: 'density';
    };

const impossible = (reason: ImpossibleReason): ConversionResult => ({ verdict: 'impossible', reason });

const reasonOf = (relation: Exclude<UnitRelation, 'exact'>): ImpossibleReason =>
  relation === 'unknown' ? 'unknown-unit' : 'incompatible-units';

/**
 * Converts a recipe requirement into the unit of a stock entry, with an explicit
 * verdict. `relateUnits`/`convertQuantities` remain the single conversion mechanics
 * (no duplication): this function only adds the typed verdict.
 */
export function convertRequired(quantity: number, requiredUnit: string, availableUnit: string): ConversionResult {
  if (!Number.isFinite(quantity)) return impossible('invalid-quantity');
  const relation = relateUnits(parseMeasure(requiredUnit), requiredUnit, parseMeasure(availableUnit), availableUnit);
  if (relation !== 'exact') return impossible(reasonOf(relation));
  const value = convertQuantities(
    quantity,
    parseMeasure(requiredUnit),
    requiredUnit,
    parseMeasure(availableUnit),
    availableUnit
  );
  // `relation === 'exact'` guarantees a finite number here (convertQuantities only
  // returns null for a non-finite quantity, already excluded).
  return { verdict: 'exact', value: value as number };
}
