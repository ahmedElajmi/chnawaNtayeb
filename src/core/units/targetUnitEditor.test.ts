import { describe, expect, it } from 'vitest';
import { targetUnitFromInput, validateTargetUnitInput } from './targetUnitEditor';
import type { TargetDimension, TargetUnit } from './targetModel';

const DIMS: TargetDimension[] = [
  { id: 'DIM_1', code: 'MASS', base_unit_id: 'UNT_GRAM', is_active: true },
  { id: 'DIM_2', code: 'VOLUME', base_unit_id: 'UNT_ML', is_active: true },
];
const UNITS: TargetUnit[] = [
  { id: 'UNT_1', code: 'KILOGRAM', symbol: 'kg', dimension_id: 'DIM_1', base_factor: 1000, is_active: true },
  { id: 'UNT_2', code: 'PIECE', is_active: true },
];

describe('validateTargetUnitInput — editor validation against the target model', () => {
  it('accepts a complete submission (dimension + factor, true symbol, French name)', () => {
    expect(
      validateTargetUnitInput(
        { code: 'QUARTER_KG', symbol: '¼kg', dimensionCode: 'MASS', base_factor: 250, nameFr: 'Quart de kilo' },
        UNITS,
        DIMS
      )
    ).toEqual([]);
    expect(
      targetUnitFromInput(
        { code: 'QUARTER_KG', symbol: '¼kg', dimensionCode: 'MASS', base_factor: 250, nameFr: 'x' },
        DIMS
      )
    ).toEqual({
      code: 'QUARTER_KG',
      symbol: '¼kg',
      dimension_id: 'DIM_1',
      base_factor: 250,
      is_active: true,
    });
  });

  it('accepts a counted unit: no dimension, no factor, no symbol required', () => {
    expect(validateTargetUnitInput({ code: 'GOUSSE', nameFr: 'Gousse' }, UNITS, DIMS)).toEqual([]);
    expect(targetUnitFromInput({ code: 'GOUSSE', nameFr: 'x' }, DIMS)).toEqual({ code: 'GOUSSE', is_active: true });
  });

  it('refuses a bad, missing or duplicated code', () => {
    expect(validateTargetUnitInput({ code: '', nameFr: 'x' }, UNITS, DIMS)).toEqual([
      { field: 'code', reason: 'required' },
    ]);
    expect(validateTargetUnitInput({ code: '¼kg', nameFr: 'x' }, UNITS, DIMS)).toEqual([
      { field: 'code', reason: 'invalid' },
    ]);
    expect(validateTargetUnitInput({ code: 'KILOGRAM', nameFr: 'x' }, UNITS, DIMS)).toEqual([
      { field: 'code', reason: 'duplicate' },
    ]);
    // Editing keeps its own code:
    expect(validateTargetUnitInput({ code: 'KILOGRAM', nameFr: 'x' }, UNITS, DIMS, 'UNT_1')).toEqual([]);
  });

  it('never invents: factor without dimension, bad factor, padded symbol, empty name', () => {
    expect(
      validateTargetUnitInput({ code: 'X', dimensionCode: null, base_factor: 5, nameFr: 'x' }, UNITS, DIMS)
    ).toEqual([{ field: 'base_factor', reason: 'without-dimension' }]);
    expect(
      validateTargetUnitInput({ code: 'X', dimensionCode: 'MASS', base_factor: -1, nameFr: 'x' }, UNITS, DIMS)
    ).toEqual([{ field: 'base_factor', reason: 'invalid' }]);
    expect(validateTargetUnitInput({ code: 'X', symbol: ' kg ', nameFr: 'x' }, UNITS, DIMS)).toEqual([
      { field: 'symbol', reason: 'spaces' },
    ]);
    expect(validateTargetUnitInput({ code: 'X', nameFr: '  ' }, UNITS, DIMS)).toEqual([
      { field: 'name', reason: 'required' },
    ]);
  });

  it('refuses an unknown dimension code (never requalified)', () => {
    // An unknown dimension code is refused (never requalified); the type-level union of
    // the input already excludes a third dimension, so the runtime check is exercised
    // through an untyped read of the same call:
    const bad = { code: 'X', dimensionCode: 'COUNT' as unknown as 'MASS' | 'VOLUME' | null, nameFr: 'x' };
    expect(validateTargetUnitInput(bad, UNITS, DIMS)).toEqual([{ field: 'dimension', reason: 'unknown' }]);
  });
});
