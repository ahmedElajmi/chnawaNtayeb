/**
 * The global i18n core (lot i18n-dynamique, chef decision of 26/11: the target architecture
 * is implemented DIRECTLY — the embedded `<field>_<langue>` fields are migrated to the
 * database then removed; no dual system, no silent fallback to the old model).
 *
 * Model, per the validated orientation ("tables de traduction relationnelles par entité
 * réellement localisable — jamais de table universelle, jamais de JSON de persistance,
 * jamais d'EAV"):
 * - a **languages registry** in the database (one row per language: code, writing
 *   direction, activation, display order) — the interface languages follow it;
 * - **one translation table per localizable entity**, one row per (entity, language),
 *   typed columns per localized property — never a universal table, never JSON columns.
 *
 * This module holds the PURE rules: shapes, validation, resolution with the same fallback
 * semantics as `pickLocalized` (`src/core/shared/localized.ts`, preserved). The storage
 * adapters and the stores build on these types; nothing here reads a database, a file or
 * a global.
 */

import { LANGUAGE_CODES, languageInfo, type Language } from '../shared/language';

/** One row of the languages registry (collection `languages` / table `languages`). */
export interface LanguageDoc {
  /** Unique, stable, never re-used by another language (removal = deactivation). */
  code: string;
  /** Writing direction of the language ('rtl' | 'ltr') — drives the interface layout. */
  direction: 'rtl' | 'ltr';
  /** False = removed from the interface without deleting its translations. */
  is_active: boolean;
  /** Display order of the language pickers. */
  order: number;
}

const isValidLanguageCode = (code: unknown): code is string =>
  typeof code === 'string' && /^[a-z0-9_-]{1,16}$/.test(code);

/** Re-reads a language registry row from outside; null when invalid (never repaired). */
export function parseStoredLanguage(raw: unknown): LanguageDoc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (!isValidLanguageCode(shape.code)) return null;
  if (shape.direction !== 'rtl' && shape.direction !== 'ltr') return null;
  if (typeof shape.is_active !== 'boolean') return null;
  if (typeof shape.order !== 'number' || !Number.isFinite(shape.order)) return null;
  return { code: shape.code, direction: shape.direction, is_active: shape.is_active, order: shape.order };
}

/** Languages the interface may display, in registry order (active only). */
export function activeLanguages(registry: readonly LanguageDoc[]): Language[] {
  const known = new Set<string>(LANGUAGE_CODES);
  const list = registry
    .filter((l) => l.is_active)
    .sort((a, b) => a.order - b.order)
    .map((l) => l.code)
    .filter((code) => known.has(code));
  return list as Language[];
}

/**
 * One row of a per-entity translation table: one row per (entity, language), typed
 * columns per localized property — never a universal table, never a JSON column.
 * Each concrete table extends this base with its own columns; `fields` lists them.
 */
export interface TranslationRow {
  /** Technical id of the localized entity (foreign key, NEVER a code or a label). */
  entityId: string;
  language: Language;
}

/** The localized properties of each entity table (the typed columns). */
export const TRANSLATION_FIELDS = {
  recipe: ['name', 'description', 'tip'] as const,
  recipeStep: ['instruction'] as const,
  ingredient: ['name'] as const,
  category: ['name'] as const,
  unit: ['name', 'description'] as const,
  region: ['name'] as const,
} as const;

export type LocalizableEntity = keyof typeof TRANSLATION_FIELDS;

export type RowFields<E extends LocalizableEntity> = Record<(typeof TRANSLATION_FIELDS)[E][number], string>;

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * Validates one translation row against its entity's field list: the language must be a
 * known content language, at least one field must be a non-empty text, no unknown field
 * is tolerated (the shape is strict — a wrong row is rejected, never repaired).
 * Returns the clean row or null.
 */
export function parseStoredTranslation<E extends LocalizableEntity>(
  entity: E,
  raw: unknown,
  read: (row: Record<string, unknown>) => Pick<TranslationRow, 'entityId' | 'language'> | null
): (Pick<TranslationRow, 'entityId' | 'language'> & RowFields<E>) | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  const key = read(shape);
  if (!key || !isText(key.entityId)) return null;
  if (!(LANGUAGE_CODES as readonly string[]).includes(key.language)) return null;
  const allowed = new Set<string>(TRANSLATION_FIELDS[entity]);
  const clean: Record<string, string> = {};
  let any = false;
  for (const [field, value] of Object.entries(shape)) {
    if (!allowed.has(field)) continue;
    if (isText(value)) {
      clean[field] = value.trim();
      any = true;
    } else if (value !== undefined) {
      return null; // a known field present but not a text: the row is broken, reject it
    }
  }
  if (!any) return null;
  return { entityId: key.entityId, language: key.language, ...clean } as Pick<TranslationRow, 'entityId' | 'language'> &
    RowFields<E>;
}

/**
 * Resolves the localized texts of one entity from its translation rows (one row per
 * language), with the SAME fallback semantics as `pickLocalized` (the language's fallback
 * list, French always included). Empty = nothing stored — never a guessed value.
 */
export function resolveEntityTexts(
  rows: readonly (Pick<TranslationRow, 'entityId' | 'language'> & Record<string, string>)[],
  fields: readonly string[],
  language: Language
): Record<string, string> {
  const byLanguage = new Map(rows.map((row) => [row.language, row]));
  const resolved: Record<string, string> = {};
  for (const field of fields) {
    let value = '';
    for (const lang of languageInfo(language).fallback) {
      const row = byLanguage.get(lang);
      const candidate = row?.[field]?.trim();
      if (candidate) {
        value = candidate;
        break;
      }
    }
    resolved[field] = value;
  }
  return resolved;
}
