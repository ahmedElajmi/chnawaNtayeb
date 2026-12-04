import { describe, expect, it } from 'vitest';
import {
  createEntityId,
  ENTITY_ID_PREFIXES,
  ENTITY_ID_PATTERN,
  entityIdSuffix,
  generateUniqueEntityId,
  isValidEntityId,
} from './entityId';

describe('technical identifiers (chef-validated frame)', () => {
  it('generates PREFIX_<20 digits> with the per-entity prefix', () => {
    for (const prefix of Object.values(ENTITY_ID_PREFIXES)) {
      const id = createEntityId(prefix);
      expect(isValidEntityId(prefix, id)).toBe(true);
      expect(ENTITY_ID_PATTERN.test(id)).toBe(true);
    }
  });

  it('never generates sequential ids: two calls differ', () => {
    const a = createEntityId(ENTITY_ID_PREFIXES.unit);
    const b = createEntityId(ENTITY_ID_PREFIXES.unit);
    expect(a).not.toBe(b);
  });

  it('validates strictly: wrong prefix, wrong shape, wrong length are refused', () => {
    const id = createEntityId(ENTITY_ID_PREFIXES.unit);
    expect(isValidEntityId(ENTITY_ID_PREFIXES.dimension, id)).toBe(false); // prefix must match
    expect(isValidEntityId(ENTITY_ID_PREFIXES.unit, 'kg')).toBe(false); // a slug is not a technical id
    expect(isValidEntityId(ENTITY_ID_PREFIXES.unit, 'UNT_12345')).toBe(false); // wrong suffix length
    expect(isValidEntityId(ENTITY_ID_PREFIXES.unit, 'UNT_1234567890123456789a')).toBe(false); // letter
  });

  it('the suffix comes from the numeric alphabet only (Nano ID, CSPRNG)', () => {
    for (let i = 0; i < 20; i++) expect(/^[0-9]{20}$/.test(entityIdSuffix())).toBe(true);
  });

  it('retries on a storage-level collision within a bounded number of attempts', () => {
    let calls = 0;
    const id = generateUniqueEntityId(
      ENTITY_ID_PREFIXES.unit,
      (_candidate) => {
        calls++;
        return calls <= 2; // collide twice, then free
      },
      () => '00000000000000000000'
    );
    expect(id).toBe('UNT_00000000000000000000');
    expect(calls).toBe(3);
  });

  it('refuses after the bounded attempts (the storage stays consistent, nothing overwrites)', () => {
    expect(() =>
      generateUniqueEntityId(
        ENTITY_ID_PREFIXES.unit,
        () => true,
        () => '00000000000000000000',
        3
      )
    ).toThrow();
  });
});
