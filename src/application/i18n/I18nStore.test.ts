import { describe, expect, it } from 'vitest';
import { createMemoryRegistry } from '@/core/units';
import type { SyncedCollectionState } from '../sync/SyncedCollectionStore';
import { Store } from '../store';
import type { TranslationCollections } from './I18nStore';
import { I18nStore } from './I18nStore';
import type { LanguageRegistryDoc } from '@/core/i18n';
import { translationRowDoc } from '@/core/i18n';
import { languageRegistryDoc, parseStoredLanguageRegistryDocs, parseStoredTranslationDocs } from '@/core/i18n';

/** A minimal fake of the synced collection store: same state shape, same subscribe/getState. */
class FakeCollection<T> extends Store<SyncedCollectionState<T>> {
  constructor(items: T[]) {
    super({ items, loaded: true, synced: true });
  }
  start(): () => void {
    return () => {};
  }
}

const languages = [
  languageRegistryDoc('fr', 'ltr', true, 1),
  languageRegistryDoc('ar', 'rtl', true, 2),
  languageRegistryDoc('derja', 'ltr', false, 3),
];

const recipeRows = [
  translationRowDoc('recipe', 'REC_1', 'fr', { name: 'Osban', description: 'Plat du vendredi' }),
  translationRowDoc('recipe', 'REC_1', 'ar', { name: 'عصبان' }),
];

const makeStore = (languageDocs: LanguageRegistryDoc[] = languages, rows = recipeRows) =>
  new I18nStore({
    languages: new FakeCollection(languageDocs) as never,
    translations: {
      recipe: new FakeCollection(rows) as never,
      recipeStep: new FakeCollection([]) as never,
      ingredient: new FakeCollection([]) as never,
      category: new FakeCollection([]) as never,
      unit: new FakeCollection([]) as never,
      region: new FakeCollection([]) as never,
    } as unknown as TranslationCollections,
  });

describe('I18nStore — the global translation mechanism', () => {
  it('offers the ACTIVE languages in registry order; empty registry offers none', () => {
    expect(makeStore().getState().languages).toEqual(['fr', 'ar']);
    expect(makeStore().getState().registrySynced).toBe(true);
    expect(makeStore([]).getState().languages).toEqual([]); // nothing configured yet
  });

  it('returns the rows of one entity instance (live, deletion markers excluded)', () => {
    const store = makeStore();
    expect(store.rowsOf('recipe', 'REC_1').length).toBe(2);
    expect(store.rowsOf('recipe', 'REC_2')).toEqual([]);
    expect(store.rowsOf('ingredient', 'REC_1')).toEqual([]);
  });

  it('resolves the texts in one language through the shared fallback chain', () => {
    const store = makeStore();
    // ar: name from the ar row; description has no ar text → falls back to fr (shared chain):
    expect(store.textsOf('recipe', 'REC_1', 'ar')).toEqual({ name: 'عصبان', description: 'Plat du vendredi', tip: '' });
    expect(store.textsOf('recipe', 'REC_1', 'fr')).toEqual({ name: 'Osban', description: 'Plat du vendredi', tip: '' });
    // derja falls back (chain: derja → fr → ar → derja_ar):
    expect(store.textsOf('recipe', 'REC_1', 'derja')).toEqual({
      name: 'Osban',
      description: 'Plat du vendredi',
      tip: '',
    });
  });

  it('nothing stored = empty texts, never a guessed value', () => {
    expect(makeStore(languages, []).textsOf('recipe', 'REC_1', 'fr')).toEqual({ name: '', description: '', tip: '' });
  });
});

describe('list readers (server-side re-reading by the core)', () => {
  it('drops invalid registry rows and invalid translation rows', () => {
    expect(parseStoredLanguageRegistryDocs([languages[0], { nope: true }, null])).toEqual([languages[0]]);
    const read = parseStoredTranslationDocs('recipe');
    expect(read(recipeRows)).toEqual(recipeRows);
    expect(read([recipeRows[0], { broken: 1 }])).toEqual([recipeRows[0]]);
  });

  it('the memory registry stays untouched (sanity of the imports)', () => {
    expect(createMemoryRegistry([], [])).toBeDefined();
  });
});
