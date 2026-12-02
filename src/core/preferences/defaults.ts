import { isLanguage } from '../shared/language';
import type { UserPreferences } from './types';

export const DEFAULT_PREFERENCES: UserPreferences = {
  language: 'derja',
  default_servings: 4,
  mode: 'system',
  // Legacy field, kept for compatibility only: theme selection never comes from
  // device preferences (themes are assigned by the backoffice, lot 2.6.1 dossier).
  themeId: '',
  dietary_filter: 'all',
};

/** Repairs preferences read from storage (old formats, missing or invalid fields). */
export function normalizePreferences(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') return DEFAULT_PREFERENCES;
  const parsed = { ...(raw as Record<string, unknown>) };
  // v1 stored `theme: 'light' | 'dark'` instead of `mode`
  if (!parsed.mode && (parsed.theme === 'light' || parsed.theme === 'dark')) parsed.mode = parsed.theme;
  delete parsed.theme;
  // The unified stock model removed `pantryStaples`: the legacy field never comes back.
  delete parsed.pantryStaples;
  const prefs = { ...DEFAULT_PREFERENCES, ...parsed } as UserPreferences;
  if (!['light', 'dark', 'system'].includes(prefs.mode)) prefs.mode = 'system';
  if (typeof prefs.themeId !== 'string') prefs.themeId = '';
  if (!isLanguage(prefs.language)) prefs.language = DEFAULT_PREFERENCES.language;
  return prefs;
}
