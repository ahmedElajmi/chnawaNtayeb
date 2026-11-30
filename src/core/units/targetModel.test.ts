import { describe, expect, it } from 'vitest';
import { UNIT_CORRESPONDENCE, baseUnitCorrespondenceOf, correspondenceOfLabel } from './unitCorrespondence';
import {
  baseTokensOf,
  parseStoredTargetDimension,
  parseStoredTargetUnit,
  validateTargetRegistry,
  type TargetDimension,
  type TargetUnit,
} from './targetModel';
import { unitIdFromLabel } from './info';
import { MASS, VOLUME, parseMeasure } from './units';

describe('validated unit correspondence (chef review 26/11, framework § 11.16)', () => {
  it('covers every unit the code materializes (35 lines, ids = the historical slugs)', () => {
    expect(UNIT_CORRESPONDENCE).toHaveLength(35);
    const slugs = new Set(UNIT_CORRESPONDENCE.map((line) => unitIdFromLabel(line.label)));
    expect(slugs.has('')).toBe(false); // every label yields a usable slug
    expect(slugs.size).toBe(35); // distinct slugs — no collision in the correspondence
  });

  it('reads the factors exactly as the code in force declares them (never requalified)', () => {
    for (const line of UNIT_CORRESPONDENCE) {
      if (!line.dimension || line.baseFactor === null) continue;
      const table = line.dimension === 'MASS' ? MASS : VOLUME;
      const tableFactor = table[line.label.toLowerCase()] ?? table[unitIdFromLabel(line.label)];
      if (tableFactor !== undefined) {
        expect(tableFactor).toBe(line.baseFactor); // standard unit: the table is the source
        continue;
      }
      // Commercial label with an embedded quantity (« barquette (250 g) »): the factor
      // comes from the written form the code already parses — never requalified.
      const measure = parseMeasure(line.label);
      expect(measure?.kind).toBe(line.dimension === 'MASS' ? 'mass' : 'volume');
      expect(measure?.amount).toBe(line.baseFactor);
    }
  });

  it('the litre is LITER (verified by the chef); symbols only for TRUE symbols', () => {
    expect(correspondenceOfLabel('L')?.code).toBe('LITER');
    const withSymbol = UNIT_CORRESPONDENCE.filter((line) => line.symbol !== null);
    expect(withSymbol.map((line) => line.code)).toEqual([
      'KILOGRAM',
      'GRAM',
      'LITER',
      'MILLILITER',
      'CENTILITER',
      'DECILITER',
    ]);
    // A commercial description is NEVER a symbol (chef framework § 3):
    expect(correspondenceOfLabel('barquette (250 g)')?.symbol).toBeNull();
  });

  it('exactly one base unit per dimension, factor 1 (the two-pass anchor)', () => {
    expect(baseUnitCorrespondenceOf('MASS')).toMatchObject({ code: 'GRAM', baseFactor: 1 });
    expect(baseUnitCorrespondenceOf('VOLUME')).toMatchObject({ code: 'MILLILITER', baseFactor: 1 });
  });

  it('carries the validated French display names (35 of 35, never empty)', () => {
    expect(UNIT_CORRESPONDENCE.every((line) => line.nameFr.trim() !== '')).toBe(true);
    expect(correspondenceOfLabel('kg')?.nameFr).toBe('Kilogramme');
    expect(correspondenceOfLabel('c.à.s')?.nameFr).toBe('Cuillère à soupe');
    expect(correspondenceOfLabel('L')?.nameFr).toBe('Litre');
    // The names are distinct from the written forms where it matters (the label stays
    // the historical written form, verbatim):
    expect(correspondenceOfLabel('100 g')).toMatchObject({ label: '100 g', nameFr: 'Paquet de 100 g' });
  });

  it('the ambiguous « c.à.s / L » never appears; spoons are volume WITHOUT a factor', () => {
    expect(UNIT_CORRESPONDENCE.some((line) => line.label.includes('/'))).toBe(false);
    expect(correspondenceOfLabel('c.à.s')).toMatchObject({
      code: 'TABLESPOON',
      dimension: 'VOLUME',
      baseFactor: null,
    });
  });
});

const dim = (id: string, code: 'MASS' | 'VOLUME', base_unit_id?: string): TargetDimension => ({
  id,
  code,
  ...(base_unit_id ? { base_unit_id } : {}),
  is_active: true,
});
const unit = (id: string, code: string, rest: Partial<TargetUnit> = {}): TargetUnit => ({
  id,
  code,
  is_active: true,
  ...rest,
});

describe('target registry model (chef framework § 11.16, review § A–B)', () => {
  it('parses the well-formed rows and REJECTS the malformed ones (C3, never repaired)', () => {
    expect(parseStoredTargetDimension({ id: 'DIM_01234567890123456789', code: 'MASS', is_active: true })).toMatchObject(
      { code: 'MASS' }
    );
    expect(parseStoredTargetDimension({ id: 'x', code: 'COUNT' })).toBeNull(); // no COUNT dimension
    expect(parseStoredTargetDimension({ id: 'BAD ID!', code: 'MASS' })).toBeNull();
    expect(parseStoredTargetDimension({ id: 'DIM_x', code: 'MASS', base_unit_id: 'bad!' })).toBeNull();
    expect(parseStoredTargetUnit({ id: 'UNT_x', code: 'KILOGRAM', symbol: 'kg', is_active: true })).toMatchObject({
      symbol: 'kg',
    });
    expect(parseStoredTargetUnit({ id: 'UNT_x', code: 'kilogram' })).toBeNull(); // code is UPPER
    expect(parseStoredTargetUnit({ id: 'UNT_x', code: 'KILOGRAM', symbol: ' padded ' })).toBeNull();
    expect(parseStoredTargetUnit({ id: 'UNT_x', code: 'KILOGRAM', base_factor: -1 })).toBeNull();
    expect(parseStoredTargetUnit({ id: 'UNT_x', code: 'KILOGRAM', base_factor: Number.NaN })).toBeNull();
  });

  it('validates the assembled registry: coherent two-pass chains pass with zero problems', () => {
    const mass = dim('DIM_1', 'MASS', 'UNT_g');
    const volume = dim('DIM_2', 'VOLUME', 'UNT_ml');
    const problems = validateTargetRegistry(
      [
        unit('UNT_g', 'GRAM', { dimension_id: 'DIM_1', base_factor: 1 }),
        unit('UNT_ml', 'MILLILITER', { dimension_id: 'DIM_2', base_factor: 1 }),
        unit('UNT_kg', 'KILOGRAM', { dimension_id: 'DIM_1', base_factor: 1000, symbol: 'kg' }),
        unit('UNT_piece', 'PIECE'), // counted: no dimension, no factor
        unit('UNT_cas', 'TABLESPOON', { dimension_id: 'DIM_2', base_factor: null }), // documented pending
      ],
      [mass, volume]
    );
    expect(problems).toEqual([]);
  });

  it('reports the integrity violations explicitly (duplicates, missing links, wrong base)', () => {
    expect(validateTargetRegistry([unit('UNT_a', 'PIECE'), unit('UNT_a', 'BUNCH')], [])).toContain('duplicate-id');
    expect(validateTargetRegistry([unit('UNT_a', 'PIECE'), unit('UNT_b', 'PIECE')], [])).toContain('duplicate-code');
    expect(validateTargetRegistry([unit('UNT_a', 'piece')], [])).toContain('code-invalid');
    expect(
      validateTargetRegistry([unit('UNT_kg', 'KILOGRAM', { dimension_id: 'DIM_9', base_factor: 1000 })], [])
    ).toContain('unknown-dimension');
    expect(
      validateTargetRegistry(
        [unit('UNT_g', 'GRAM', { dimension_id: 'DIM_1', base_factor: 1 })],
        [dim('DIM_1', 'MASS', 'UNT_gone')]
      )
    ).toContain('base-unit-missing-dimension-link');
    expect(
      validateTargetRegistry(
        [unit('UNT_g', 'GRAM', { dimension_id: 'DIM_1', base_factor: 1000 })],
        [dim('DIM_1', 'MASS', 'UNT_g')]
      )
    ).toContain('base-unit-factor-not-1');
    // A counted unit with a factor is a contradiction (no COUNT dimension):
    expect(validateTargetRegistry([unit('UNT_a', 'PIECE', { base_factor: 3 })], [])).toContain(
      'dimension-without-base-factor'
    );
  });

  it('derives the runtime resolution tokens (id, code, symbol — nothing persisted)', () => {
    expect(baseTokensOf(unit('UNT_kg', 'KILOGRAM', { symbol: 'kg' }))).toEqual([
      'UNT_kg',
      'unt_kg',
      'KILOGRAM',
      'kilogram',
      'kg',
    ]);
    expect(baseTokensOf(unit('UNT_piece', 'PIECE'))).toEqual(['UNT_piece', 'unt_piece', 'PIECE', 'piece']);
  });
});
