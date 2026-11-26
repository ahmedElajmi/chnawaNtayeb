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

describe('migrateIngredientPurchaseUnit — M2 v2 (chef-validated model)', () => {
  it('resolves the legacy label to the registry id and preserves it verbatim (label never poses as an id)', () => {
    const legacy = { id: 'ing_x', unit_default: 'pièce' };
    const migrated = migrateIngredientPurchaseUnit(legacy) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('piece'); // the genuine registry id (slug)
    expect(migrated.default_purchase_unit_legacy_label).toBe('pièce'); // written form, verbatim
    expect('unit_default' in migrated).toBe(false); // never re-emitted
  });

  it('an unresolved label parks verbatim in the legacy field with a null id (nothing invented)', () => {
    const legacy = { id: 'ing_x', unit_default: 'c.à.s / L' };
    const migrated = migrateIngredientPurchaseUnit(legacy) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBeNull();
    expect(migrated.default_purchase_unit_legacy_label).toBe('c.à.s / L');
  });

  it('an id-shaped value unknown to the seed is kept as-is (never degraded, FK lives at the write)', () => {
    // A custom unit id validated by the live registry at write time (F2-L2-c): a re-read
    // by the seed resolver preserves it — the audit a1 surfaces any dangling id.
    const doc = { id: 'ing_x', default_purchase_unit_id: 'pieces-5' };
    const migrated = migrateIngredientPurchaseUnit(doc) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('pieces-5');
    expect('default_purchase_unit_legacy_label' in migrated).toBe(false);
    // A NON-id-shaped label unknown to the seed still parks verbatim with a null id.
    const labeled = migrateIngredientPurchaseUnit({ id: 'ing_y', unit_default: 'Sachet 500' }) as Record<
      string,
      unknown
    >;
    expect(labeled.default_purchase_unit_id).toBeNull();
    expect(labeled.default_purchase_unit_legacy_label).toBe('Sachet 500');
  });

  it('a value that already is the registry id stays untouched (no history invented)', () => {
    const doc = { id: 'ing_x', default_purchase_unit_id: 'kg' };
    expect(migrateIngredientPurchaseUnit(doc)).toBe(doc); // same reference, untouched
  });

  it('documents migrated by the v1 rename converge: their label becomes legacy + id resolves', () => {
    const doc = { id: 'ing_x', default_purchase_unit_id: 'pièce' }; // v1 output
    const migrated = migrateIngredientPurchaseUnit(doc) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('piece');
    expect(migrated.default_purchase_unit_legacy_label).toBe('pièce');
  });

  it('M2 v2 is idempotent (a migrated document — the legacy field present — is untouched)', () => {
    const doc = {
      id: 'ing_x',
      default_purchase_unit_id: 'piece',
      default_purchase_unit_legacy_label: 'pièce',
    };
    expect(migrateIngredientPurchaseUnit(doc)).toBe(doc);
  });

  it('a document with neither field gets the explicit null (model completeness, no invention)', () => {
    const doc = { id: 'ing_x', name_fr: 'X' };
    const migrated = migrateIngredientPurchaseUnit(doc) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBeNull();
    expect('default_purchase_unit_legacy_label' in migrated).toBe(false);
    // idempotent: re-running returns the document untouched
    expect(migrateIngredientPurchaseUnit(migrated as Record<string, unknown>)).toBe(migrated);
  });

  it('M2 never writes or deduces conversion_reference_unit_id; it travels verbatim when present', () => {
    const doc = { id: 'ing_x', unit_default: 'kg', conversion_reference_unit_id: 'g' };
    const migrated = migrateIngredientPurchaseUnit(doc) as Record<string, unknown>;
    expect(migrated.default_purchase_unit_id).toBe('kg'); // exact identity resolution
    expect(migrated.default_purchase_unit_legacy_label).toBe('kg'); // written form preserved
    expect(migrated.conversion_reference_unit_id).toBe('g'); // never deduced, never dropped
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
