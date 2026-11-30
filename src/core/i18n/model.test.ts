import { describe, expect, it } from 'vitest';
import type { TranslationRow } from './model';
import { activeLanguages, parseStoredLanguage, parseStoredTranslation, resolveEntityTexts } from './model';

describe('languages registry', () => {
  it('reads a valid registry row and refuses a broken one (never repaired)', () => {
    expect(parseStoredLanguage({ code: 'fr', direction: 'ltr', is_active: true, order: 1 })).toEqual({
      code: 'fr',
      direction: 'ltr',
      is_active: true,
      order: 1,
    });
    expect(parseStoredLanguage({ code: 'FR!', direction: 'ltr', is_active: true, order: 1 })).toBeNull();
    expect(parseStoredLanguage({ code: 'fr', direction: 'sideways', is_active: true, order: 1 })).toBeNull();
    expect(parseStoredLanguage({ code: 'fr', direction: 'ltr', order: 1 })).toBeNull();
    expect(parseStoredLanguage(null)).toBeNull();
  });

  it('offers the active languages in registry order (known content languages only)', () => {
    const registry = [
      { code: 'ar', direction: 'rtl' as const, is_active: true, order: 3 },
      { code: 'fr', direction: 'ltr' as const, is_active: true, order: 1 },
      { code: 'derja', direction: 'ltr' as const, is_active: false, order: 2 },
      { code: 'xx', direction: 'ltr' as const, is_active: true, order: 0 }, // unknown: not offered
    ];
    expect(activeLanguages(registry)).toEqual(['fr', 'ar']);
  });
});

describe('translation rows', () => {
  const readKey = (row: Record<string, unknown>) =>
    typeof row.unit_id === 'string' && typeof row.language === 'string'
      ? { entityId: row.unit_id, language: row.language as never }
      : null;

  it('reads a valid unit translation row (typed columns, at least one text)', () => {
    expect(parseStoredTranslation('unit', { unit_id: 'UNT_1', language: 'fr', name: 'Kilogramme' }, readKey)).toEqual({
      entityId: 'UNT_1',
      language: 'fr',
      name: 'Kilogramme',
    });
    expect(
      parseStoredTranslation(
        'unit',
        { unit_id: 'UNT_1', language: 'fr', name: 'Kilogramme', description: 'Un kilo' },
        readKey
      )
    ).toEqual({ entityId: 'UNT_1', language: 'fr', name: 'Kilogramme', description: 'Un kilo' });
  });

  it('refuses an unknown field, an empty row, a wrong language, a missing key', () => {
    expect(parseStoredTranslation('unit', { unit_id: 'U', language: 'fr', color: 'red' }, readKey)).toBeNull();
    expect(parseStoredTranslation('unit', { unit_id: 'U', language: 'fr', name: '' }, readKey)).toBeNull();
    expect(parseStoredTranslation('unit', { unit_id: 'U', language: 'de', name: 'x' }, readKey)).toBeNull();
    expect(parseStoredTranslation('unit', { language: 'fr', name: 'x' }, readKey)).toBeNull();
    // A field of ANOTHER entity's table is unknown here (strict per-entity shape):
    expect(parseStoredTranslation('unit', { unit_id: 'U', language: 'fr', tip: 'x' }, readKey)).toBeNull();
  });

  it("accepts only the fields of the entity's own table (ingredient = name only)", () => {
    expect(
      parseStoredTranslation('ingredient', { ingredient_id: 'ING_1', language: 'fr', name: 'Tomate' }, (row) =>
        typeof row.ingredient_id === 'string' && typeof row.language === 'string'
          ? { entityId: row.ingredient_id, language: row.language as never }
          : null
      )
    ).toEqual({ entityId: 'ING_1', language: 'fr', name: 'Tomate' });
  });
});

describe('resolution — same fallback semantics as pickLocalized', () => {
  const rows: (Pick<TranslationRow, 'entityId' | 'language'> & Record<string, string>)[] = [
    { entityId: 'ING_1', language: 'fr', name: 'Tomate' },
    { entityId: 'ING_1', language: 'ar', name: 'طماطم' },
  ];

  it('returns the requested language when present', () => {
    expect(resolveEntityTexts(rows, ['name'], 'ar')).toEqual({ name: 'طماطم' });
  });

  it("falls back through the language's chain (derja_ar → ar → derja → fr), never invents", () => {
    // The real chain of derja_ar is [derja_ar, ar, derja, fr]: Arabic wins here.
    expect(resolveEntityTexts(rows, ['name'], 'derja_ar')).toEqual({ name: 'طماطم' });
    expect(resolveEntityTexts(rows, ['name'], 'derja')).toEqual({ name: 'Tomate' }); // derja absent → fr
    expect(resolveEntityTexts([], ['name'], 'fr')).toEqual({ name: '' }); // nothing stored: empty, never guessed
  });
});
