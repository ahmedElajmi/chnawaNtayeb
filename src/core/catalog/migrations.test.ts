import { describe, expect, it } from 'vitest';
import { migrateIngredient, migrateIngredientPurchaseUnit, migrateIngredients } from './migrations';
import { initialIngredients } from './seed/initialIngredients';

const base = {
  id: 'ing_x',
  name_fr: 'X',
  name_derja: 'X',
  name_ar: 'X',
  category: 'vegetables' as const,
  default_purchase_unit_id: 'kg',
};

describe('migrateIngredient', () => {
  it('moves the legacy unit_default label to default_purchase_unit_id (M2, lot F2-L2-a2)', () => {
    const legacy = {
      id: 'ing_x',
      name_fr: 'X',
      name_derja: '',
      name_ar: '',
      category: 'vegetables' as const,
      unit_default: 'pièce',
    };
    const migrated = migrateIngredientPurchaseUnit(legacy) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('pièce'); // the value travels verbatim
    expect('unit_default' in migrated).toBe(false); // never re-emitted
  });

  it('M2 is re-runnable without damage (no-op when the new field is present)', () => {
    const doc = { id: 'ing_x', default_purchase_unit_id: 'kg' };
    expect(migrateIngredientPurchaseUnit(doc)).toBe(doc); // same reference, untouched
  });

  it('M2 keeps a document with neither field untouched (the parser refuses it)', () => {
    const doc = { id: 'ing_x', name_fr: 'X' };
    expect(migrateIngredientPurchaseUnit(doc)).toBe(doc);
  });

  it('M2 never writes the transitional fields and preserves them verbatim when present', () => {
    // A document already carrying the transitional fields (written by the audit
    // application, F2-L2-a1): M2 neither invents, nor deduces, nor drops them.
    const doc = {
      id: 'ing_x',
      unit_default: 'pièce',
      default_purchase_unit_legacy_label: 'pièce (ancien libellé)',
      conversion_reference_unit_id: 'g',
    };
    const migrated = migrateIngredientPurchaseUnit(doc) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('pièce'); // label moved verbatim
    expect(migrated.default_purchase_unit_legacy_label).toBe('pièce (ancien libellé)');
    expect(migrated.conversion_reference_unit_id).toBe('g');
    // And M2 alone never CREATES either field:
    expect(
      'default_purchase_unit_legacy_label' in
        (migrateIngredientPurchaseUnit({ id: 'x', unit_default: 'kg' }) as Record<string, unknown>)
    ).toBe(false);
    expect(
      'conversion_reference_unit_id' in
        (migrateIngredientPurchaseUnit({ id: 'x', unit_default: 'kg' }) as Record<string, unknown>)
    ).toBe(false);
  });

  it('the price migration runs on top of the renamed field (old docs stay readable end to end)', () => {
    const migrated = migrateIngredient({
      id: 'ing_x',
      name_fr: 'X',
      name_derja: '',
      name_ar: '',
      category: 'vegetables' as const,
      unit_default: 'kg',
      default_price_tnd: 2.5,
    } as never);
    expect(migrated.default_purchase_unit_id).toBe('kg');
    expect(migrated.price_min_tnd).toBe(2.5);
    expect(migrated.price_max_tnd).toBe(2.5);
  });

  it('turns the old fixed price into a range', () => {
    const migrated = migrateIngredient({ ...base, default_price_tnd: 2.5 });
    expect(migrated).toEqual({ ...base, price_min_tnd: 2.5, price_max_tnd: 2.5 });
    expect('default_price_tnd' in migrated).toBe(false);
  });

  it('keeps a range, puts an inverted one back in order and completes a missing bound', () => {
    expect(migrateIngredient({ ...base, price_min_tnd: 1, price_max_tnd: 2 })).toMatchObject({
      price_min_tnd: 1,
      price_max_tnd: 2,
    });
    expect(migrateIngredient({ ...base, price_min_tnd: 3, price_max_tnd: 2 })).toMatchObject({
      price_min_tnd: 2,
      price_max_tnd: 3,
    });
    expect(migrateIngredient({ ...base, price_max_tnd: 4 })).toMatchObject({ price_min_tnd: 4, price_max_tnd: 4 });
    expect(migrateIngredient(base)).toMatchObject({ price_min_tnd: 0, price_max_tnd: 0 });
  });

  it('keeps a photo and drops an empty one', () => {
    expect(
      migrateIngredient({ ...base, price_min_tnd: 1, price_max_tnd: 1, image_url: ' https://a.b/c.jpg ' })
    ).toHaveProperty('image_url', 'https://a.b/c.jpg');
    expect('image_url' in migrateIngredient({ ...base, price_min_tnd: 1, price_max_tnd: 1, image_url: '' })).toBe(
      false
    );
  });

  it('leaves the built-in catalog unchanged', () => {
    expect(migrateIngredients(initialIngredients)).toEqual(initialIngredients);
  });
});

describe('migrateIngredient: built-in market ranges', () => {
  const tomato = initialIngredients.find((i) => i.id === 'ing_tomate')!;
  const { price_min_tnd: lo, price_max_tnd: hi } = tomato;

  it('every built-in ingredient has a real range (min < max)', () => {
    expect(initialIngredients.filter((i) => !(i.price_min_tnd < i.price_max_tnd))).toEqual([]);
  });

  it('a single price within the built-in range becomes that range', () => {
    const middle = Math.round(((lo + hi) / 2) * 10) / 10;
    expect(migrateIngredient({ ...tomato, price_min_tnd: middle, price_max_tnd: middle })).toMatchObject({
      price_min_tnd: lo,
      price_max_tnd: hi,
    });
  });

  it('keeps a single price the chef set outside of it, and a range the chef set', () => {
    expect(migrateIngredient({ ...tomato, price_min_tnd: 9, price_max_tnd: 9 })).toMatchObject({
      price_min_tnd: 9,
      price_max_tnd: 9,
    });
    expect(migrateIngredient({ ...tomato, price_min_tnd: 2, price_max_tnd: 2.1 })).toMatchObject({
      price_min_tnd: 2,
      price_max_tnd: 2.1,
    });
  });
});
