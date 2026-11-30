/**
 * Memoized conversions (V12 § 12 step 2, F2 dossier § 5/§ 7: "conversions memoïsées
 * hors boucle"): unit texts are parsed once and unit pairs related once, reused across
 * the engine loops. The mechanics stay single-source in `units.ts`
 * (`relateUnits`/`convertQuantities`) — the table only caches parses and relations.
 *
 * Pure: a table is created per use and never global. Caches are keyed by
 * `unitLookupKey` (case and spacing insensitive) for unit texts and by JSON arrays of
 * those keys for pairs — unambiguous and collision-free even for labels containing
 * `|`, spaces or brackets. The quantity (and its `invalid-quantity` guard) stays
 * outside the caches: a non-finite call can never poison a cached pair.
 */

import { unitLookupKey } from './info';
import { convertQuantities, parseMeasure, relateUnits, type Measure, type UnitRelation } from './units';
import type { ConversionResult, ImpossibleReason } from './verdicts';

export interface ConversionTable {
  /** Same contract as `convertRequired`, memoized per unit pair. */
  convertRequired(quantity: number, requiredUnit: string, availableUnit: string): ConversionResult;
  /** Distinct unit pairs resolved so far (observability and tests). */
  size(): number;
}

export function createConversionTable(): ConversionTable {
  const measures = new Map<string, Measure | null>();
  const relations = new Map<string, UnitRelation>();
  const parsed = (unit: string): Measure | null => {
    const key = unitLookupKey(unit);
    let measure = measures.get(key);
    if (measure === undefined) {
      measure = parseMeasure(unit);
      measures.set(key, measure);
    }
    return measure;
  };
  return {
    convertRequired(quantity, requiredUnit, availableUnit) {
      if (!Number.isFinite(quantity)) return { verdict: 'impossible', reason: 'invalid-quantity' };
      const pairKey = JSON.stringify([unitLookupKey(requiredUnit), unitLookupKey(availableUnit)]);
      let relation = relations.get(pairKey);
      if (relation === undefined) {
        relation = relateUnits(parsed(requiredUnit), requiredUnit, parsed(availableUnit), availableUnit);
        relations.set(pairKey, relation);
      }
      if (relation === 'unknown') return { verdict: 'impossible', reason: 'unknown-unit' as ImpossibleReason };
      if (relation === 'incompatible') {
        return { verdict: 'impossible', reason: 'incompatible-units' as ImpossibleReason };
      }
      const value = convertQuantities(
        quantity,
        parsed(requiredUnit),
        requiredUnit,
        parsed(availableUnit),
        availableUnit
      );
      if (value === null) return { verdict: 'impossible', reason: 'incompatible-units' as ImpossibleReason };
      return { verdict: 'exact', value };
    },
    size: () => relations.size,
  };
}
