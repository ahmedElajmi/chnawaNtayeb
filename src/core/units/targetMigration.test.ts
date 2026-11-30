import { describe, expect, it } from 'vitest';
import { planUnitMigration, isAlreadyMigrated } from './targetMigration';
import { UNIT_CORRESPONDENCE } from './unitCorrespondence';
import { unitIdFromLabel, type UnitInfo } from './info';

const unit = (patch: Partial<UnitInfo>): UnitInfo => ({
  id: 'kg',
  label: 'kg',
  kind: 'mass',
  description_fr: '',
  description_derja: '',
  description_ar: '',
  dimension: 'mass',
  factor_to_base: 1000,
  ...patch,
});

describe('unit migration plan toward the target registry (chef order 26/11)', () => {
  it('matches every seeded unit deterministically (id first, then the normalized label)', () => {
    const plan = planUnitMigration([
      unit({}), // id 'kg', label 'kg'
      unit({ id: 'c-a-s', label: 'c.à.s', dimension: 'volume', factor_to_base: undefined }),
      unit({ id: 'kilogrammes', label: 'kilogrammes', dimension: 'mass', factor_to_base: 1000 }),
    ]);
    expect(plan.matches).toHaveLength(2);
    expect(plan.matches[0]).toMatchObject({ unit_id: 'c-a-s', target: { code: 'TABLESPOON' } });
    expect(plan.matches[1]).toMatchObject({ unit_id: 'kg', matchedBy: 'label', target: { code: 'KILOGRAM' } });
    // A mere written variant does NOT resolve (no fuzzy matching — the historical
    // correspondences come from the a1 audit, applied once by the migration):
    expect(plan.unresolvable).toEqual([
      { unit_id: 'kilogrammes', label: 'kilogrammes', reason: 'no-correspondence-line' },
    ]);
  });

  it('reports a custom unit as UNRESOLVABLE (the target code is never invented)', () => {
    const plan = planUnitMigration([unit({ id: 'custom_ing_unit', label: 'barquette maison', kind: 'count' })]);
    expect(plan.matches).toEqual([]);
    expect(plan.unresolvable).toEqual([
      { unit_id: 'custom_ing_unit', label: 'barquette maison', reason: 'no-correspondence-line' },
    ]);
  });

  it('reports factor divergences verbatim (never requalified silently)', () => {
    const plan = planUnitMigration([unit({ factor_to_base: 999 })]);
    expect(plan.matches[0].factorDivergence).toEqual({ persisted: 999, validated: 1000 });
    // Absent factor (spoons): no divergence is invented either way
    const spoons = planUnitMigration([unit({ id: 'c-a-s', label: 'c.à.s', factor_to_base: undefined })]);
    expect(spoons.matches[0].factorDivergence).toBeNull();
  });

  it('reports dimension divergences verbatim', () => {
    const plan = planUnitMigration([unit({ dimension: 'volume' })]); // kg declared in volume!
    expect(plan.matches[0].dimensionDivergence).toEqual({ persisted: 'volume', validated: 'MASS' });
  });

  it('never matches two documents onto one code (the second is reported)', () => {
    // Two documents of the same label map to the same line — the second is reported:
    const plan = planUnitMigration([unit({}), unit({ id: 'kg2', label: 'kg' })]);
    expect(plan.matches).toHaveLength(1);
    expect(plan.unresolvable).toEqual([{ unit_id: 'kg2', label: 'kg', reason: 'code-KILOGRAM-already-matched' }]);
    // A different slug with no correspondence line is simply unresolvable:
    const other = planUnitMigration([unit({}), unit({ id: 'kilogramme', label: 'kilogramme' })]);
    expect(other.unresolvable).toEqual([
      { unit_id: 'kilogramme', label: 'kilogramme', reason: 'no-correspondence-line' },
    ]);
  });

  it('is exhaustive over the validated correspondence and order-independent', () => {
    // Every correspondence line is reachable from its label through the seed derivation:
    for (const line of UNIT_CORRESPONDENCE) {
      const plan = planUnitMigration([unit({ id: unitIdFromLabel(line.label), label: line.label })]);
      expect(plan.matches, line.code).toHaveLength(1);
      expect(plan.matches[0].target.code).toBe(line.code);
    }
    const a = planUnitMigration([unit({}), unit({ id: 'c-a-s', label: 'c.à.s' })]);
    const b = planUnitMigration([unit({ id: 'c-a-s', label: 'c.à.s' }), unit({})]);
    expect(a.matches.map((m) => m.target.code)).toEqual(['TABLESPOON', 'KILOGRAM']);
    expect(a.matches.map((m) => m.target.code)).toEqual(b.matches.map((m) => m.target.code));
  });

  it('an already-migrated unit (UNT_ id) is never re-planned', () => {
    expect(isAlreadyMigrated('UNT_01234567890123456789')).toBe(true);
    expect(isAlreadyMigrated('kg')).toBe(false);
  });
});
