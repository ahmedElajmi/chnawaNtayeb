import { describe, expect, it } from 'vitest';
import { collectionSpec } from './collections';

/** The i18n collections (lot i18n-dynamique): one translation table per localizable
 *  entity + the languages registry. The server ALWAYS re-reads what it serves through
 *  the core parser (broken rows dropped, never repaired). */
const TRANSLATION_COLLECTIONS = [
  'recipe_translations',
  'recipe_step_translations',
  'ingredient_translations',
  'category_translations',
  'unit_translations',
  'region_translations',
] as const;

const VALID_ROW = {
  id: 'TRA_ING_1-fr',
  entity_id: 'ING_1',
  language: 'fr',
  name: 'Tomate',
  revision: 3,
};

/** A collection that must exist: the spec or a loud failure. */
const spec = (name: string) => {
  const found = collectionSpec(name);
  if (!found) throw new Error(`collection ${name} not declared in the registry`);
  return found;
};

describe('i18n collections registry', () => {
  it('declares every translation collection with public read and publisher write', () => {
    for (const name of TRANSLATION_COLLECTIONS) {
      const found = spec(name);
      expect(found.read, name).toBe('public');
      expect(found.write, name).toBe('publisher');
    }
    const languages = spec('languages');
    expect(languages.read).toBe('public');
    expect(languages.write).toBe('publisher');
  });

  it('parses valid rows through the core (typed columns of the entity only)', () => {
    expect(spec('ingredient_translations').parse(VALID_ROW)).toEqual({
      id: 'TRA_ING_1-fr',
      entity_id: 'ING_1',
      language: 'fr',
      fields: { name: 'Tomate' },
      revision: 3,
    });
    expect(
      spec('recipe_translations').parse({ id: 'TRA_R-fr', entity_id: 'R', language: 'fr', name: 'T', tip: 'Astuce' })
    ).toEqual({
      id: 'TRA_R-fr',
      entity_id: 'R',
      language: 'fr',
      fields: { name: 'T', tip: 'Astuce' },
    });
    expect(
      spec('unit_translations').parse({ id: 'TRA_U-fr', entity_id: 'U', language: 'fr', description: 'Un kilo' })
    ).toEqual({ id: 'TRA_U-fr', entity_id: 'U', language: 'fr', fields: { description: 'Un kilo' } });
  });

  it('drops broken rows (wrong language, no text, wrong shape) — never repaired', () => {
    expect(spec('ingredient_translations').parse({ ...VALID_ROW, language: 'de' })).toBeNull();
    expect(spec('ingredient_translations').parse({ ...VALID_ROW, name: 42 })).toBeNull();
    expect(spec('ingredient_translations').parse({ ...VALID_ROW, name: '' })).toBeNull();
    expect(
      spec('languages').parse({ id: 'fr', code: 'fr', direction: 'sideways', is_active: true, order: 1 })
    ).toBeNull();
  });

  it('parses a valid languages registry row (identity = code)', () => {
    expect(
      spec('languages').parse({ id: 'derja_ar', code: 'derja_ar', direction: 'rtl', is_active: true, order: 4 })
    ).toEqual({ id: 'derja_ar', code: 'derja_ar', direction: 'rtl', is_active: true, order: 4 });
    expect(
      spec('languages').parse({ id: 'french', code: 'fr', direction: 'ltr', is_active: true, order: 1 })
    ).toBeNull(); // the id MUST be the code
  });
});
