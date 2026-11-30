import { describe, expect, it } from 'vitest';
import {
  languageRegistryDoc,
  parseStoredLanguageRegistryDoc,
  parseStoredTranslationDoc,
  resolveTranslationDocTexts,
  translationDocId,
  translationRowDoc,
} from './persistence';

describe('translation row documents (persisted i18n)', () => {
  it('builds a deterministic physical id from the logical key (entity, language)', () => {
    expect(translationDocId('tomate', 'fr')).toBe('TRA_tomate-fr');
    expect(translationDocId('UNT_58154512285117887245', 'derja_ar')).toBe('TRA_UNT_58154512285117887245-derja_ar');
  });

  it('builds a row document with the entity\u2019s typed columns only, trimmed (flat relational shape)', () => {
    expect(translationRowDoc('unit', 'UNT_1', 'fr', { name: '  Kilogramme ', description: 'Un kilo' })).toEqual({
      id: 'TRA_UNT_1-fr',
      entity_id: 'UNT_1',
      language: 'fr',
      name: 'Kilogramme',
      description: 'Un kilo',
    });
    // A field of another entity's table is never written:
    expect(translationRowDoc('ingredient', 'ING_1', 'fr', { tip: 'nope' } as never)).toEqual({
      id: 'TRA_ING_1-fr',
      entity_id: 'ING_1',
      language: 'fr',
    });
  });

  it('reads a stored row strictly: shape, language, typed columns', () => {
    expect(
      parseStoredTranslationDoc('unit', {
        id: 'TRA_UNT_1-fr',
        entity_id: 'UNT_1',
        language: 'fr',
        name: 'Kilogramme',
        description: 'Un kilo',
        revision: 7,
      })
    ).toEqual({
      id: 'TRA_UNT_1-fr',
      entity_id: 'UNT_1',
      language: 'fr',
      name: 'Kilogramme',
      description: 'Un kilo',
      revision: 7,
    });
    // A row that holds ONLY foreign fields has no text at all: it is invalid (dropped):
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: 'U', language: 'fr', tip: 'x' })).toBeNull();
    // Broken rows are dropped:
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: 'U', language: 'de', name: 'x' })).toBeNull();
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: 'U', language: 'fr', name: 42 })).toBeNull();
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: '', language: 'fr', name: 'x' })).toBeNull();
    expect(parseStoredTranslationDoc('unit', { id: '', entity_id: 'U', language: 'fr', name: 'x' })).toBeNull();
    expect(parseStoredTranslationDoc('unit', 'nope')).toBeNull();
    // No text and no deletion marker: nothing to store:
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: 'U', language: 'fr' })).toBeNull();
    // A deletion marker travels (the synchronization must learn about it):
    expect(parseStoredTranslationDoc('unit', { id: 'x', entity_id: 'U', language: 'fr', deleted: true })).toEqual({
      id: 'x',
      entity_id: 'U',
      language: 'fr',
      deleted: true,
    });
  });
});

describe('language registry documents (persisted i18n)', () => {
  it('builds a document whose identity is the code', () => {
    expect(languageRegistryDoc('derja_ar', 'rtl', true, 4)).toEqual({
      id: 'derja_ar',
      code: 'derja_ar',
      direction: 'rtl',
      is_active: true,
      order: 4,
    });
  });

  it('reads a stored registry row: the id MUST be the code', () => {
    expect(
      parseStoredLanguageRegistryDoc({ id: 'fr', code: 'fr', direction: 'ltr', is_active: true, order: 1 })
    ).toEqual({
      id: 'fr',
      code: 'fr',
      direction: 'ltr',
      is_active: true,
      order: 1,
    });
    expect(
      parseStoredLanguageRegistryDoc({ id: 'french', code: 'fr', direction: 'ltr', is_active: true, order: 1 })
    ).toBeNull();
    expect(
      parseStoredLanguageRegistryDoc({ id: 'fr', code: 'fr', direction: 'ltr', is_active: true, order: '1' })
    ).toBeNull();
    expect(
      parseStoredLanguageRegistryDoc({ id: 'fr', code: 'FR', direction: 'ltr', is_active: true, order: 1 })
    ).toBeNull();
    expect(parseStoredLanguageRegistryDoc(null)).toBeNull();
  });
});

describe('resolution from persisted rows', () => {
  it('resolves the texts of one entity through the shared fallback chain', () => {
    const docs = [
      translationRowDoc('ingredient', 'ING_1', 'fr', { name: 'Tomate' }),
      translationRowDoc('ingredient', 'ING_1', 'ar', { name: 'طماطم' }),
    ];
    expect(resolveTranslationDocTexts('ingredient', docs, 'ar')).toEqual({ name: 'طماطم' });
    expect(resolveTranslationDocTexts('ingredient', docs, 'derja')).toEqual({ name: 'Tomate' });
    expect(resolveTranslationDocTexts('ingredient', docs, 'fr')).toEqual({ name: 'Tomate' });
    // A deletion marker no longer contributes:
    expect(resolveTranslationDocTexts('ingredient', [docs[0], { ...docs[1], deleted: true }], 'ar')).toEqual({
      name: 'Tomate',
    });
  });
});
