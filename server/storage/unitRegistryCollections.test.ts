import { describe, expect, it } from 'vitest';
import { collectionSpec } from './collections';

/**
 * Server write switch of the central unit registry (audit D C1, chef GO 28/11 — strict and
 * SYMMETRIC with the client's 27/11 reading switch): `units` and `unit_dimensions` accept
 * the TARGET form only. A legacy document is refused at the boundary (`invalid_document`),
 * never requalified, never stored — no dual system. PRECONDITION of the switch: migration
 * M4 must have run on the space before the endpoints serve it in this form.
 */

const TARGET_UNIT = {
  id: 'UNT_01634445288239516286',
  code: 'KILOGRAM',
  symbol: 'kg',
  dimension_id: 'DIM_01634445288239516286',
  base_factor: 1000,
  is_active: true,
};

const TARGET_DIMENSION = {
  id: 'DIM_02634445288239516286',
  code: 'MASS',
  base_unit_id: 'UNT_01634445288239516286',
  is_active: true,
};

const spec = (name: string) => {
  const found = collectionSpec(name);
  if (!found) throw new Error(`collection ${name} not declared in the registry`);
  return found;
};

describe('unit registry collections — strict target-form write switch', () => {
  it('accepts the target documents verbatim (units, unit_dimensions)', () => {
    expect(spec('units').parse(TARGET_UNIT)).toEqual(TARGET_UNIT);
    // A minimal counted unit (no symbol, no dimension, no factor) is accepted too:
    expect(spec('units').parse({ id: 'UNT_03634445288239516286', code: 'PIECE', is_active: true })).toEqual({
      id: 'UNT_03634445288239516286',
      code: 'PIECE',
      is_active: true,
    });
    expect(spec('unit_dimensions').parse({ ...TARGET_DIMENSION, base_unit_id: undefined })).toEqual({
      id: TARGET_DIMENSION.id,
      code: 'MASS',
      is_active: true,
    });
    expect(spec('unit_dimensions').parse(TARGET_DIMENSION)).toEqual(TARGET_DIMENSION);
  });

  it('refuses the legacy documents at the boundary (never requalified, never stored)', () => {
    // The M1-era editorial document (label/kind/description, slug id):
    expect(
      spec('units').parse({
        id: 'kg',
        label: 'kg',
        kind: 'mass',
        description_fr: 'Kilogramme',
        description_derja: '',
        description_ar: '',
        dimension: 'mass',
        factor_to_base: 1000,
        active: true,
      })
    ).toBeNull();
    // The M1-era dimension document (mass/volume id, localized labels):
    expect(spec('unit_dimensions').parse({ id: 'mass', label_fr: 'Masse', label_derja: '', label_ar: '' })).toBeNull();
  });

  it('refuses malformed target documents (C3 — rejected, never repaired)', () => {
    expect(spec('units').parse({ ...TARGET_UNIT, code: 'not-a-code' })).toBeNull();
    expect(spec('units').parse({ ...TARGET_UNIT, base_factor: 0 })).toBeNull();
    expect(spec('units').parse({ ...TARGET_UNIT, base_factor: -1 })).toBeNull();
    expect(spec('units').parse({ ...TARGET_UNIT, symbol: ' padded ' })).toBeNull();
    // dimension_id is shape-checked here (id pattern); its EXISTENCE in the registry is
    // the registry-level integrity check (`validateTargetRegistry`), not a parse concern:
    expect(spec('units').parse({ ...TARGET_UNIT, dimension_id: 'mass' })).not.toBeNull();
    expect(spec('units').parse({ ...TARGET_UNIT, dimension_id: 'has space' })).toBeNull();
    expect(spec('unit_dimensions').parse({ ...TARGET_DIMENSION, code: 'COUNT' })).toBeNull();
    // base_unit_id is shape-checked here too; its EXISTENCE (a live UNT_ unit, factor 1)
    // is the registry-level integrity check, not a parse concern:
    expect(spec('unit_dimensions').parse({ ...TARGET_DIMENSION, base_unit_id: 'kg' })).not.toBeNull();
    expect(spec('unit_dimensions').parse({ ...TARGET_DIMENSION, base_unit_id: 'has space' })).toBeNull();
  });
});
