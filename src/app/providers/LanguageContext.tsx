import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { languageInfo, localizedField, pickLocalized, type Language } from '@/core/shared';
import type { LocalizableEntity } from '@/core/i18n';
import type { ChefTip, RecipeStep } from '@/core/catalog';
import { translations, TranslationDictionary } from '@/shared/i18n/translations';
import { useContainer, useStore } from '@/app/ContainerContext';

/** Any item with a localized name (`name_fr`, `name_derja`, `name_ar`, optional variants). */
type LocalizedName = { name_fr: string; id?: string };

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: TranslationDictionary;
  dir: 'ltr' | 'rtl';
  getIngredientName: (item: LocalizedName) => string;
  getRecipeName: (recipe: LocalizedName) => string;
  getRecipeDesc: (recipe: { id?: string; description_fr: string }) => string;
  getThemeName: (theme: LocalizedName) => string;
  /** Name in another language, shown under the main one; '' when it would only repeat it */
  getSecondaryName: (item: LocalizedName, entity?: LocalizableEntity) => string;
  /** Sorts named items (ingredients, recipes...) alphabetically in the current language */
  compareNames: (a: LocalizedName, b: LocalizedName, entity?: LocalizableEntity) => number;
  getStepText: (step: RecipeStep) => string;
  getChefTip: (recipe: { id?: string; chef_tip?: ChefTip }) => string;
  /** Any localized field (`<field>_<language>`) of an item, in the current language with its fallbacks */
  getLocalized: (item: object, field: string) => string;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const container = useContainer();
  const { preferences } = container;
  // The global i18n mechanism (languages registry + per-entity translation rows): the
  // store re-renders this provider whenever the rows land or change (live sync).
  useStore(container.i18n);
  const [language, setLanguageState] = useState<Language>(() => preferences.load().language);
  const info = languageInfo(language);

  useEffect(() => {
    document.documentElement.dir = info.dir;
    document.documentElement.lang = info.htmlLang;
  }, [info]);

  const setLanguage = (newLang: Language) => {
    preferences.save({ language: newLang });
    setLanguageState(newLang);
  };

  const t = translations[language] || translations.derja;
  const dir = info.dir;

  // Every content text follows the chosen language, with the fallbacks of its LANGUAGES entry.
  // The GLOBAL i18n mechanism is consulted FIRST (the translation rows in the database);
  // TRANSITIONAL fallback: until the migration sweep is verified, the legacy embedded
  // fields are still the stored data — this fallback DISAPPEARS with them in the same lot
  // (it is a read compatibility path, never a re-introduction of embedded fields).
  const fromI18n = (entity: LocalizableEntity, item: { id?: string }, field: string): string =>
    item.id ? (container.i18n.textsOf(entity, item.id, language)[field] ?? '') : '';
  const localizedText = (entity: LocalizableEntity, item: object, field: string): string =>
    fromI18n(entity, item as { id?: string }, field) || pickLocalized(language, localizedField(item, field));

  const getLocalized = (item: object, field: string) => pickLocalized(language, localizedField(item, field));
  const getIngredientName = (item: LocalizedName) => localizedText('ingredient', item, 'name');
  const getRecipeName = (recipe: LocalizedName) => localizedText('recipe', recipe, 'name');
  const getRecipeDesc = (recipe: { id?: string; description_fr: string }) =>
    localizedText('recipe', recipe, 'description');
  const getStepText = (step: RecipeStep) => localizedText('recipeStep', step, 'instruction');
  const getChefTip = (recipe: { id?: string; chef_tip?: ChefTip }) =>
    fromI18n('recipe', recipe, 'tip') || (recipe.chef_tip ? pickLocalized(language, recipe.chef_tip) : '');
  const getThemeName = (theme: LocalizedName) => pickLocalized(language, localizedField(theme, 'name'));

  // French under the Arabic family (derja, Arabic), derja under French. The name of the
  // OTHER language comes from the global mechanism first (same transitional fallback).
  const getSecondaryName = (item: LocalizedName, entity: LocalizableEntity = 'ingredient') => {
    const main = getIngredientName(item).trim();
    const otherLanguage: Language = info.family === 'fr' ? 'derja' : 'fr';
    const otherFromI18n = item.id ? (container.i18n.textsOf(entity, item.id, otherLanguage).name ?? '') : '';
    const other = otherFromI18n || (localizedField(item, 'name')[otherLanguage]?.trim() ?? '');
    return other && other.toLowerCase() !== main.toLowerCase() ? other : '';
  };

  const collator = useMemo(
    () => new Intl.Collator(info.collation, { sensitivity: 'base', numeric: true }),
    [info.collation]
  );
  // Stable while the language does not change (used in memoized sorts of long lists)
  const compareNames = useCallback(
    (a: LocalizedName, b: LocalizedName, entity: LocalizableEntity = 'ingredient') =>
      collator.compare(localizedText(entity, a, 'name'), localizedText(entity, b, 'name')),
    // `localizedText` closes over `language` and the i18n store: listed explicitly
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
    [collator, language, container.i18n]
  );

  return (
    <LanguageContext.Provider
      value={{
        language,
        setLanguage,
        t,
        dir,
        getIngredientName,
        getRecipeName,
        getRecipeDesc,
        getThemeName,
        getSecondaryName,
        compareNames,
        getStepText,
        getChefTip,
        getLocalized,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
};

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
}
