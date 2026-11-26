/**
 * CT-A2 contract tests — central unit registry (lot F2, execution dossier § 3).
 * Proves: alias resolution (case/spacing insensitive, plurals), exact standard
 * factors derived from base factors, the identity rule (every known unit —
 * dimensioned, counted, deactivated — converts to itself with the exact factor 1),
 * and the integrity rules C3/C4 (one base per dimension, positive finite factors,
 * unique aliases after normalization, protection of referenced units by
 * deactivation, ids never deleted).
 */

import { describe, expect, it } from 'vitest';
import { createMemoryRegistry, validateUnitRegistry, type RegistryUnitAlias, type UnitRecord } from './registry';

/** Registry fixture derived from the existing code tables (seed derivation, nothing invented):
 *  mass g/kg/composed purchase, volume ml/cl/L/composed/spoon-without-established-factor,
 *  counted units without dimension, one deactivated unit (C4), no « c.à.s / L ». */
const units: UnitRecord[] = [
  { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
  { id: 'kg', dimension: 'mass', factorToBase: 1000, active: true },
  { id: '500-g', dimension: 'mass', factorToBase: 500, active: true },
  { id: 'ml', dimension: 'volume', factorToBase: 1, active: true },
  { id: 'cl', dimension: 'volume', factorToBase: 10, active: true },
  { id: 'l', dimension: 'volume', factorToBase: 1000, active: true },
  { id: '400-ml-box', dimension: 'volume', factorToBase: 400, active: true },
  { id: 'cas', dimension: 'volume', active: true },
  { id: 'cac', dimension: 'volume', active: true },
  { id: 'piece', active: true },
  { id: 'botte', active: true },
  { id: 'retired-box', active: false },
];

const aliases: RegistryUnitAlias[] = [
  { alias: 'gr', unitId: 'g' },
  { alias: 'KG', unitId: 'kg' },
  { alias: 'litre', unitId: 'l' },
  { alias: 'litres', unitId: 'l' },
  { alias: 'pièces', unitId: 'piece' },
  { alias: '500 g', unitId: '500-g' },
  { alias: 'boîte (400 ml)', unitId: '400-ml-box' },
  { alias: 'c.à.s', unitId: 'cas' },
  { alias: 'c.à.c', unitId: 'cac' },
];

const registry = createMemoryRegistry(units, aliases);

describe('validateUnitRegistry — integrity rules (C3/C4)', () => {
  it('accepts the derived fixture', () => {
    expect(validateUnitRegistry(units, aliases)).toEqual([]);
  });

  it('requires exactly one base unit (factor 1) per dimension', () => {
    const doubled: UnitRecord[] = [
      { id: 'g', dimension: 'mass', factorToBase: 1, active: true },
      { id: 'kg', dimension: 'mass', factorToBase: 1, active: true },
    ];
    expect(validateUnitRegistry(doubled, [])).toEqual([{ field: 'unit', id: 'kg', problem: 'base-not-unique' }]);
  });

  it('requires a dimension for every factor, and positive finite factors', () => {
    const problems = validateUnitRegistry(
      [
        { id: 'bad1', factorToBase: 10, active: true },
        { id: 'bad2', dimension: 'mass', factorToBase: 0, active: true },
        { id: 'bad3', dimension: 'mass', factorToBase: -2, active: true },
        { id: 'bad4', dimension: 'mass', factorToBase: Number.POSITIVE_INFINITY, active: true },
      ],
      []
    );
    expect(problems).toEqual([
      { field: 'unit', id: 'bad1', problem: 'factor-without-dimension' },
      { field: 'unit', id: 'bad2', problem: 'factor-not-positive-finite' },
      { field: 'unit', id: 'bad3', problem: 'factor-not-positive-finite' },
      { field: 'unit', id: 'bad4', problem: 'factor-not-positive-finite' },
    ]);
  });

  it('requires unique aliases after normalization, pointing at known units', () => {
    const problems = validateUnitRegistry(units, [
      { alias: 'kg', unitId: 'kg' },
      { alias: 'KG ', unitId: 'kg' },
      { alias: 'gr', unitId: 'ghost' },
      { alias: '   ', unitId: 'g' },
    ]);
    expect(problems).toEqual([
      { field: 'alias', alias: 'KG ', problem: 'duplicate-alias' },
      { field: 'alias', alias: 'gr', problem: 'alias-unknown-unit' },
      { field: 'alias', alias: '   ', problem: 'alias-empty' },
    ]);
  });

  it('requires valid and unique unit ids', () => {
    const problems = validateUnitRegistry(
      [
        { id: 'Bad Id!', active: true },
        { id: 'g', active: true },
        { id: 'g', active: true },
      ],
      []
    );
    expect(problems).toEqual([
      { field: 'unit', id: 'Bad Id!', problem: 'invalid-id' },
      { field: 'unit', id: 'g', problem: 'duplicate-id' },
    ]);
  });
});

describe('createMemoryRegistry — resolution', () => {
  it('resolves units by id, including deactivated ones (historical ids stay resolvable)', () => {
    expect(registry.byId('kg')?.dimension).toBe('mass');
    expect(registry.byId('retired-box')?.active).toBe(false);
    expect(registry.byId('ghost')).toBeNull();
  });

  it('resolves tokens through aliases, case and spacing insensitive ("KG", " pièces ")', () => {
    expect(registry.byToken('KG')?.id).toBe('kg');
    expect(registry.byToken(' pièces ')?.id).toBe('piece');
    expect(registry.byToken('500 g')?.id).toBe('500-g');
  });

  it('resolves a unit id as its own token; unknown tokens stay null', () => {
    expect(registry.byToken('botte')?.id).toBe('botte');
    expect(registry.byToken('c.à.s / L')).toBeNull();
  });

  it('derives exact standard factors from the base factors (kg→g, g→kg, cl→ml, 500-g→kg)', () => {
    expect(registry.standardFactor('kg', 'g')).toEqual({ factor: 1000 });
    expect(registry.standardFactor('g', 'kg')).toEqual({ factor: 0.001 });
    expect(registry.standardFactor('cl', 'ml')).toEqual({ factor: 10 });
    expect(registry.standardFactor('500-g', 'kg')).toEqual({ factor: 0.5 });
  });

  it('returns null across dimensions, for dimensionless units and for missing factors', () => {
    expect(registry.standardFactor('g', 'ml')).toBeNull();
    expect(registry.standardFactor('piece', 'g')).toBeNull();
    expect(registry.standardFactor('g', 'piece')).toBeNull();
    // Spoon: volume unit, standard factor not established yet — no silent invention.
    expect(registry.standardFactor('cas', 'ml')).toBeNull();
  });

  it('resolves only known units; unknown ids yield null factors', () => {
    expect(registry.standardFactor('ghost', 'g')).toBeNull();
    expect(registry.standardFactor('g', 'ghost')).toBeNull();
  });
});

describe('identity rule — every known unit converts to itself with the exact factor 1', () => {
  it('holds for every record of the fixture: mass, volume, counted, deactivated', () => {
    for (const unit of units) {
      expect(registry.standardFactor(unit.id, unit.id)).toEqual({ factor: 1 });
    }
  });
});
