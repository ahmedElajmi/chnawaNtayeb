/**
 * Persisted form of the global i18n model (lot i18n-dynamique). One VERSIONED document per
 * translation row (entity + language) so the shared-collection synchronization applies as
 * for every admin collection (`revision` by the database, deletion marker travels). The
 * LOGICAL key of a row is the couple (entity_id, language) — the SQL PRIMARY KEY of the
 * target table; the document id is the physical key of the active provider (deterministic,
 * rebuilt by the same migration that rewrites the entity references — see § M4).
 *
 * NOTE (chef frame, 26/11): the `TRA_`/`LNG_` prefixes are the PENDING model's choice; if
 * the validated model differs, these constants are adjusted to it — the generator and the
 * physical ids never impose an architecture (§ 13.3).
 */

import { LANGUAGE_CODES, type Language } from '../shared/language';
import type { Versioned } from '../sync/changes';
import { resolveEntityTexts, TRANSLATION_FIELDS, type LocalizableEntity, type RowFields } from './model';

/** Prefix of the translation row documents. */
export const TRANSLATION_ID_PREFIX = 'TRA';

/** Deterministic physical id of one translation row: `TRA_<entityId>-<language>`. */
export function translationDocId(entityId: string, language: Language): string {
  return `${TRANSLATION_ID_PREFIX}_${entityId}-${language}`;
}

/** One persisted translation row: the key (entity_id, language) + its typed text columns. */
export interface TranslationDoc<E extends LocalizableEntity = LocalizableEntity> extends Versioned {
  id: string;
  /** Technical id of the localized entity (foreign key, NEVER a code or a label). */
  entity_id: string;
  language: Language;
  fields: RowFields<E>;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * Re-reads one translation row from outside (database, import): STRICT shape — a known
 * field that is not a text, a wrong language, an empty entity id or no text at all makes
 * the row invalid (dropped, never repaired, C3). A deletion marker is kept as such (the
 * synchronization must learn about it); the parsed row still carries it.
 */
export function parseStoredTranslationDoc<E extends LocalizableEntity>(
  entity: E,
  raw: unknown
): TranslationDoc<E> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (typeof shape.id !== 'string' || shape.id === '') return null;
  if (typeof shape.entity_id !== 'string' || shape.entity_id === '') return null;
  if (typeof shape.language !== 'string' || !(LANGUAGE_CODES as readonly string[]).includes(shape.language))
    return null;
  const allowed = new Set<string>(TRANSLATION_FIELDS[entity]);
  const clean: Record<string, string> = {};
  let any = false;
  for (const [field, value] of Object.entries(shape)) {
    if (!allowed.has(field)) continue;
    if (isText(value)) {
      clean[field] = value.trim();
      any = true;
    } else if (value !== undefined) {
      return null; // a known column present but not a text: the row is broken, drop it
    }
  }
  if (!any && shape.deleted !== true) return null;
  const doc: TranslationDoc<E> = {
    id: shape.id,
    entity_id: shape.entity_id,
    language: shape.language as Language,
    ...clean,
  } as TranslationDoc<E>;
  if (shape.deleted === true) doc.deleted = true;
  if (typeof shape.revision === 'number') doc.revision = shape.revision;
  return doc;
}

/**
 * Groups the persisted rows of ONE entity instance (every language), resolved in the
 * requested language with the shared fallback chain (`resolveEntityTexts` in the model).
 */
export function resolveTranslationDocTexts<E extends LocalizableEntity>(
  entity: E,
  docs: readonly TranslationDoc<E>[],
  language: Language
): Record<(typeof TRANSLATION_FIELDS)[E][number], string> {
  const rows = docs
    .filter((d) => d.deleted !== true)
    .map((d) => ({ ...fieldValues(d, entity), entityId: d.entity_id, language: d.language }));
  return resolveEntityTexts(
    rows,
    (TRANSLATION_FIELDS as Record<LocalizableEntity, readonly string[]>)[entity],
    language
  ) as Record<(typeof TRANSLATION_FIELDS)[E][number], string>;
}

/** The text columns of one row (typed, read from the flat shape). */
function fieldValues<E extends LocalizableEntity>(doc: TranslationDoc<E>, entity: E): Record<string, string> {
  const row = doc as unknown as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const field of TRANSLATION_FIELDS[entity] as readonly string[]) {
    const value = row[field];
    if (isText(value)) out[field] = value;
  }
  return out;
}

/** Physical id of one language registry document: the code itself (SQL PRIMARY KEY). */
export function languageDocId(code: string): string {
  return code;
}

/** One persisted language registry row: the core `LanguageDoc` + the versioned envelope. */
export interface LanguageRegistryDoc extends Versioned {
  id: string;
  code: string;
  direction: 'rtl' | 'ltr';
  is_active: boolean;
  order: number;
}

/**
 * Re-reads one language registry row from outside: the document id MUST be the code
 * (one row per language, immovable identity), the rest follows `parseStoredLanguage`.
 */
export function parseStoredLanguageRegistryDoc(raw: unknown): LanguageRegistryDoc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as Record<string, unknown>;
  if (typeof shape.id !== 'string' || shape.id === '') return null;
  if (!isValidLanguageCode(shape.code)) return null;
  if (shape.direction !== 'rtl' && shape.direction !== 'ltr') return null;
  if (typeof shape.is_active !== 'boolean') return null;
  if (typeof shape.order !== 'number' || !Number.isFinite(shape.order)) return null;
  if (shape.code !== shape.id) return null; // the identity of the row is its code
  const doc: LanguageRegistryDoc = {
    id: shape.id,
    code: shape.code,
    direction: shape.direction,
    is_active: shape.is_active,
    order: shape.order,
  };
  if (shape.deleted === true) doc.deleted = true;
  if (typeof shape.revision === 'number') doc.revision = shape.revision;
  return doc;
}

const isValidLanguageCode = (code: unknown): code is string =>
  typeof code === 'string' && /^[a-z0-9_-]{1,16}$/.test(code);

/** Language registry rows from outside, invalid ones left out. */
export const parseStoredLanguageRegistryDocs = (list: readonly unknown[]): LanguageRegistryDoc[] =>
  list.flatMap((raw) => {
    const doc = parseStoredLanguageRegistryDoc(raw);
    return doc ? [doc] : [];
  });

/** Translation rows of ONE entity from outside, invalid ones left out. */
export const parseStoredTranslationDocs =
  <E extends LocalizableEntity>(entity: E) =>
  (list: readonly unknown[]): TranslationDoc<E>[] =>
    list.flatMap((raw) => {
      const doc = parseStoredTranslationDoc(entity, raw);
      return doc ? [doc] : [];
    });

/** Builds the persisted document of a language registry row. */
export function languageRegistryDoc(
  code: string,
  direction: 'rtl' | 'ltr',
  isActive: boolean,
  order: number
): LanguageRegistryDoc {
  return { id: languageDocId(code), code, direction, is_active: isActive, order };
}

/** Builds the persisted document of one translation row (deterministic physical id). */
export function translationRowDoc<E extends LocalizableEntity>(
  entity: E,
  entityId: string,
  language: Language,
  fields: Partial<Record<(typeof TRANSLATION_FIELDS)[E][number], string>>
): TranslationDoc<E> {
  const allowed = TRANSLATION_FIELDS[entity] as readonly string[];
  const clean: Record<string, string> = {};
  for (const [field, value] of Object.entries(fields)) {
    if (!allowed.includes(field) || !isText(value)) continue;
    clean[field] = value.trim();
  }
  return {
    id: translationDocId(entityId, language),
    entity_id: entityId,
    language,
    ...clean,
  } as TranslationDoc<E>;
}
