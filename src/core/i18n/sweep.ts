/**
 * Migration sweep of the embedded localized fields (`name_fr`, `description_derja`,
 * `chef_tip`…) into the per-entity translation tables (lot i18n-dynamique, chef frame of
 * 26/11: the target architecture DIRECTLY — the embedded fields migrate, are verified
 * exhaustively, then disappear; no dual system). PURE rules only: extraction and loss
 * verification of one item; the writes, the batches and the old-field removal belong to
 * the adapters and the later phases.
 *
 * Semantics preserved exactly:
 * - the texts are trimmed when stored (the embedded fields are read trimmed everywhere);
 * - an empty text stores NOTHING (the shared fallback chain supplies the display);
 * - `derja_ar` is optional (an absent optional variant is not a loss);
 * - the verification NEVER passes while one non-empty text is absent or altered.
 */

import type { Language } from '../shared/language';
import { TRANSLATION_FIELDS, type LocalizableEntity } from './model';
import { translationRowDoc, type TranslationDoc } from './persistence';

/** How each translation field is read from the item's embedded fields. */
type FieldReader = (source: Record<string, unknown>, language: Language) => unknown;

const FIELD_READERS: Record<LocalizableEntity, Record<string, FieldReader>> = {
  recipe: {
    name: (s, l) => s[`name_${l}`],
    description: (s, l) => s[`description_${l}`],
    tip: (s, l) => (s.chef_tip as Record<string, unknown> | undefined)?.[l],
  },
  recipeStep: {
    instruction: (s, l) => s[`instruction_${l}`],
  },
  ingredient: {
    name: (s, l) => s[`name_${l}`],
  },
  category: {
    name: (s, l) => s[`name_${l}`],
  },
  unit: {
    // The unit's label is the single (French) name; the other languages come from the
    // registry translations only — nothing is invented here.
    name: (s, l) => (l === 'fr' ? s.label : undefined),
    description: (s, l) => s[`description_${l}`],
  },
  region: {
    name: (s, l) => s[`name_${l}`],
  },
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The translation rows of ONE item: one row per language holding at least one non-empty
 * text, deterministic physical id (`TRA_<entityId>-<lang>`), trimmed values. Extracting
 * the same item twice yields the same rows (idempotent).
 */
export function extractEntityTranslations<E extends LocalizableEntity>(
  entity: E,
  entityId: string,
  source: object
): TranslationDoc<E>[] {
  const shape = source as Record<string, unknown>;
  const readers = FIELD_READERS[entity];
  const rows: TranslationDoc<E>[] = [];
  for (const language of ['fr', 'derja', 'ar', 'derja_ar'] as const) {
    const fields: Record<string, string> = {};
    let any = false;
    for (const field of TRANSLATION_FIELDS[entity] as readonly string[]) {
      const value = text(readers[field]?.(shape, language));
      if (value) {
        fields[field] = value;
        any = true;
      }
    }
    if (any) rows.push(translationRowDoc(entity, entityId, language, fields as never));
  }
  return rows;
}

/** Every content language, including the optional one. */
const ALL_LANGUAGES: readonly Language[] = ['fr', 'derja', 'ar', 'derja_ar'];

/** One verification difference: where, and what went wrong (never a silent repair). */
export interface SweepDiff {
  /** `<entityId>/<field>/<language>` */
  where: string;
  /** `missing` (non-empty text absent from the rows) | `different` (altered) | `invented` (row without an embedded text) */
  reason: 'missing' | 'different' | 'invented';
}

/**
 * Verifies the extracted rows against the item's embedded fields, language by language,
 * field by field: every non-empty embedded text MUST be present UNCHANGED (trimmed) in
 * its row, and every row text MUST come from a non-empty embedded text. Empty = lossless
 * sweep; the migration phase may only delete the old fields when this holds for EVERY
 * item (exhaustive verification, chef frame).
 */
export function checkEntityTranslations<E extends LocalizableEntity>(
  entity: E,
  entityId: string,
  source: object,
  rows: readonly TranslationDoc<E>[]
): { ok: boolean; diffs: SweepDiff[] } {
  const shape = source as Record<string, unknown>;
  const readers = FIELD_READERS[entity];
  const byLanguage = new Map(rows.map((row) => [row.language, row]));
  const diffs: SweepDiff[] = [];
  for (const language of ALL_LANGUAGES) {
    const row = byLanguage.get(language);
    for (const field of TRANSLATION_FIELDS[entity] as readonly string[]) {
      const where = `${entityId}/${field}/${language}`;
      const embedded = text(readers[field]?.(shape, language));
      const stored =
        row && row.deleted !== true ? text((row as unknown as Record<string, string | undefined>)[field]) : '';
      if (embedded && !stored) diffs.push({ where, reason: 'missing' });
      else if (embedded && stored && embedded !== stored) diffs.push({ where, reason: 'different' });
      else if (!embedded && stored) diffs.push({ where, reason: 'invented' });
    }
  }
  // Two rows for the same language would be a duplicate key: a structural fault of the
  // extraction itself, never tolerated.
  if (new Set(rows.map((r) => r.language)).size !== rows.length)
    diffs.push({ where: `${entityId}/rows`, reason: 'different' });
  return { ok: diffs.length === 0, diffs };
}

/** Result of the step sweep: the rows plus the steps still without a stable id (they are
 *  NEVER guessed — the migration phase assigns ids first, then re-extracts). */
export interface StepSweep {
  rows: TranslationDoc<'recipeStep'>[];
  /** Steps skipped because their stable id is absent (additive model evolution). */
  untaggedSteps: number;
}

/** The translation rows of ONE recipe's steps (entity = the STEP's stable id). Steps
 *  without a stable id are skipped and counted — never guessed. */
export function extractRecipeStepTranslations(recipe: { id: string; steps: object[] }): StepSweep {
  let untaggedSteps = 0;
  const rows: TranslationDoc<'recipeStep'>[] = [];
  for (const step of recipe.steps) {
    const stepId = (step as Record<string, unknown>).id;
    if (typeof stepId !== 'string' || stepId.trim() === '') {
      untaggedSteps++;
      continue;
    }
    rows.push(...extractEntityTranslations('recipeStep', stepId, step));
  }
  return { rows, untaggedSteps };
}

/** Verifies the step rows against the embedded instructions (same lossless rule); steps
 *  without a stable id are reported as such (the caller assigns ids and re-extracts). */
export function checkRecipeStepTranslations(
  recipe: { id: string; steps: object[] },
  rows: readonly TranslationDoc<'recipeStep'>[]
): { ok: boolean; diffs: SweepDiff[]; untaggedSteps: number } {
  const untaggedSteps = recipe.steps.filter(
    (s) =>
      typeof (s as Record<string, unknown>).id !== 'string' ||
      ((s as Record<string, unknown>).id as string).trim() === ''
  ).length;
  const diffs: SweepDiff[] = [];
  for (const step of recipe.steps) {
    const stepId = (step as Record<string, unknown>).id;
    if (typeof stepId !== 'string' || stepId.trim() === '') continue;
    // One entity instance per check: ONLY this step's rows (the caller may pass the rows
    // of several steps — the duplicate guard and the language maps are per-instance).
    const mine = rows.filter((r) => r.entity_id === stepId);
    diffs.push(...checkEntityTranslations('recipeStep', stepId, step, mine).diffs);
  }
  return { ok: diffs.length === 0, diffs, untaggedSteps };
}
