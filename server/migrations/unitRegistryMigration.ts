/**
 * Migration M4 — the unit registry toward the TARGET model (chef order 26/11). Re-runnable,
 * resumable, traced:
 *
 * - the plan comes from the PURE core (`planUnitMigration`): every legacy unit resolves
 *   against the VALIDATED correspondence, or is reported UNRESOLVABLE (a custom unit —
 *   the target code is never invented, the document is kept verbatim for the chef);
 * - the durable correspondence `old_id → new_id` is PERSISTED (collection
 *   `migration_unit_ids`, one line per unit and per dimension) and REUSED on every
 *   re-run — a migrated unit is NEVER given a new id (idempotence);
 * - the ids (`UNT_…`, `DIM_…`) are generated at application (centralized generator,
 *   uniqueness checked against the store), the dimension's `base_unit_id` completed in a
 *   SECOND pass (the circular dependency units ↔ dimensions is broken by passes);
 * - the legacy LABELS and DESCRIPTIONS travel to the global i18n engine (`unit_translations`,
 *   one row per language) without loss or duplication — a diverging existing row is
 *   reported, never overwritten;
 * - the legacy documents are removed ONLY after their conversion is verified — the
 *   before/after comparison and the pre-migration backup are the recovery point;
 * - the legacy `unit_aliases` rows are NEVER touched here (separate treatment: inventory,
 *   backup, proof of functional disuse, resumption strategy — chef decision).
 */

import type { DataStore } from '../storage/types';
import { translationDocId } from '../../src/core/i18n';
import {
  isAlreadyMigrated,
  parseStoredUnitInfos,
  planUnitMigration,
  type TargetUnit,
  type UnitInfo,
} from '../../src/core/units';
import { generateUniqueEntityId, type Language } from '../../src/core/shared';
import { UNIT_CORRESPONDENCE } from '../../src/core/units/unitCorrespondence';

export interface UnitMigrationReport {
  legacyUnitsRead: number;
  legacyDimensionsRead: number;
  correspondenceLinesPersisted: number;
  unitsConverted: number;
  dimensionsConverted: number;
  /** Name/description rows written to the global i18n engine. */
  translationRowsWritten: number;
  /** Diverging translation rows left verbatim and reported (never overwritten). */
  translationDivergences: string[];
  /** Legacy documents removed AFTER their conversion was verified. */
  legacyDocsRemoved: number;
  /** Legacy DIMENSION documents retired after their target replacement was verified
   *  (audit D m6, chef GO 28/11 — same verify-then-remove discipline as the units). */
  legacyDimensionsRemoved: number;
  /** Custom units the plan cannot convert (kept verbatim, chef decision). */
  unresolvable: { unit_id: string; label: string; reason: string }[];
  /** Persisted factors/dimensions differing from the validated correspondence (kept as-is). */
  divergences: string[];
  /** Verification failures (MUST be empty for the migration to hold). */
  integrityProblems: string[];
}

const persistedDivergencesOf = (
  report: UnitMigrationReport,
  matches: ReturnType<typeof planUnitMigration>['matches']
) => {
  for (const m of matches) {
    if (m.factorDivergence)
      report.divergences.push(
        `${m.unit_id}: factor persisted ${m.factorDivergence.persisted} != validated ${m.factorDivergence.validated}`
      );
    if (m.dimensionDivergence)
      report.divergences.push(
        `${m.unit_id}: dimension persisted ${m.dimensionDivergence.persisted} != validated ${m.dimensionDivergence.validated}`
      );
  }
};

/** Reads the durable correspondence artifact: old slug → new id. */
const readCorrespondence = async (store: DataStore): Promise<Map<string, string>> => {
  const map = new Map<string, string>();
  for (const id of await store.ids('migration_unit_ids')) {
    const doc = (await store.get('migration_unit_ids', id)) as Record<string, unknown> | null;
    if (doc && doc.deleted !== true && typeof doc.old_id === 'string' && typeof doc.new_id === 'string')
      map.set(doc.old_id, doc.new_id);
  }
  return map;
};

const persistCorrespondence = async (store: DataStore, oldId: string, newId: string, report: UnitMigrationReport) => {
  const existing = await store.get('migration_unit_ids', oldId);
  if (existing && existing.deleted !== true) {
    if (existing.new_id !== newId)
      report.integrityProblems.push(`correspondence ${oldId} reused for ${newId} (was ${existing.new_id})`);
    return;
  }
  await store.put('migration_unit_ids', oldId, { id: oldId, old_id: oldId, new_id: newId });
  report.correspondenceLinesPersisted++;
};

/** A free id: generated once (bounded regeneration), unique against the whole migration
 *  state — the other ids already taken and every id existing in the store (preloaded,
 *  so the uniqueness check stays synchronous for the pure generator). */
const freeId = async (store: DataStore, prefix: 'UNT' | 'DIM', taken: Set<string>): Promise<string> => {
  const generated = generateUniqueEntityId(prefix, (candidate: string) => taken.has(candidate));
  taken.add(generated);
  return generated;
};

/** Writes the i18n rows of one converted unit: ONE row per language carrying BOTH columns
 *  (`name` + `description`, the unit shape of the global engine) — an existing row is
 *  merged (its field values win, a divergence is reported, never overwritten). */
const writeTranslations = async (store: DataStore, newUnitId: string, info: UnitInfo, report: UnitMigrationReport) => {
  const byLanguage = new Map<Language, { name?: string; description?: string }>([['fr', { name: info.label }]]);
  for (const [language, field] of [
    ['fr', 'description_fr'],
    ['derja', 'description_derja'],
    ['ar', 'description_ar'],
    ['derja_ar', 'description_derja_ar'],
  ] as const) {
    const value = (info as unknown as Record<string, string | undefined>)[field];
    if (typeof value === 'string' && value.trim() !== '') {
      const entry = byLanguage.get(language) ?? {};
      entry.description = value;
      byLanguage.set(language, entry);
    }
  }
  for (const [language, columns] of byLanguage) {
    // The physical id comes from the CORE (audit D m4): one deterministic `TRA_…` builder,
    // shared with the application and the sweep — the format never drifts apart.
    const id = translationDocId(newUnitId, language);
    const existing = (await store.get('unit_translations', id)) as Record<string, unknown> | null;
    if (existing && existing.deleted !== true) {
      for (const [field, value] of Object.entries(columns)) {
        if (existing[field] !== undefined && existing[field] !== value)
          report.translationDivergences.push(`${id}: ${field} kept verbatim`);
        else if (existing[field] === undefined) {
          await store.put('unit_translations', id, { ...existing, [field]: value });
          report.translationRowsWritten++;
        }
      }
      continue; // never overwritten, never duplicated
    }
    await store.put('unit_translations', id, {
      id,
      entity_id: newUnitId,
      language,
      ...columns,
      revision: 1,
    });
    report.translationRowsWritten++;
  }
};

/**
 * Runs the migration on one store. Re-runnable: a converged run writes nothing, an
 * interrupted one resumes through the persisted correspondence.
 */
export async function migrateUnits(store: DataStore): Promise<UnitMigrationReport> {
  const report: UnitMigrationReport = {
    legacyUnitsRead: 0,
    legacyDimensionsRead: 0,
    correspondenceLinesPersisted: 0,
    unitsConverted: 0,
    dimensionsConverted: 0,
    translationRowsWritten: 0,
    translationDivergences: [],
    legacyDocsRemoved: 0,
    legacyDimensionsRemoved: 0,
    unresolvable: [],
    divergences: [],
    integrityProblems: [],
  };

  const correspondence = await readCorrespondence(store);
  const taken = new Set<string>(correspondence.values());
  // Preload every id already existing in the store (synchronous uniqueness checks):
  for (const collection of ['units', 'unit_dimensions', 'migration_unit_ids'])
    for (const id of await store.ids(collection)) taken.add(id);

  // 1. Dimensions (two passes): target documents, base link completed after the units.
  const dimIds = new Map<string, string>(); // code MASS/VOLUME → new id
  for (const code of ['MASS', 'VOLUME'] as const) {
    const artifactId = `DIM_${code}`;
    const existing = correspondence.get(artifactId);
    const id = existing ?? (await freeId(store, 'DIM', taken));
    dimIds.set(code, id);
    if (!existing) await persistCorrespondence(store, artifactId, id, report);
  }
  for (const code of ['MASS', 'VOLUME'] as const) {
    const id = dimIds.get(code) as string;
    const current = (await store.get('unit_dimensions', id)) as Record<string, unknown> | null;
    if (!current || current.deleted === true) {
      await store.put('unit_dimensions', id, {
        id,
        code,
        is_active: true,
        revision: 1,
      });
      report.dimensionsConverted++;
    }
  }

  // 2. Units: the plan decides (pure core), the migration applies and traces.
  const legacyRaw: Record<string, unknown>[] = [];
  for (const id of await store.ids('units')) {
    const doc = await store.get('units', id);
    if (doc && doc.deleted !== true) legacyRaw.push(doc);
  }
  report.legacyUnitsRead = legacyRaw.length;
  const legacy = parseStoredUnitInfos(legacyRaw).filter((u) => !isAlreadyMigrated(u.id));
  const plan = planUnitMigration(legacy);
  report.unresolvable = plan.unresolvable;
  persistedDivergencesOf(report, plan.matches);

  const unitIds = new Map<string, string>(); // old slug → new id
  const usedCodes = new Set(plan.matches.map((m) => m.target.code));
  for (const match of plan.matches) {
    const existing = correspondence.get(match.unit_id);
    const newId = existing ?? (await freeId(store, 'UNT', taken));
    unitIds.set(match.unit_id, newId);
    if (!existing) await persistCorrespondence(store, match.unit_id, newId, report);
    // The CODE is registered too: a re-run without the legacy document must NEVER
    // re-create the unit from the correspondence under a new id (idempotence).
    if (!correspondence.has(`CODE_${match.target.code}`))
      await persistCorrespondence(store, `CODE_${match.target.code}`, newId, report);
    if (!(await store.get('units', newId))) {
      const target: TargetUnit = {
        id: newId,
        code: match.target.code,
        ...(match.target.symbol ? { symbol: match.target.symbol } : {}),
        ...(match.target.dimension ? { dimension_id: dimIds.get(match.target.dimension) } : {}),
        // The PERSISTED factor stands (never requalified; a divergence was reported):
        ...(match.target.dimension
          ? { base_factor: match.factorDivergence ? match.factorDivergence.persisted : match.target.baseFactor }
          : {}),
        is_active: true,
      };
      await store.put('units', newId, target as unknown as Record<string, unknown>);
      report.unitsConverted++;
      await writeTranslations(store, newId, legacy.find((u) => u.id === match.unit_id) as UnitInfo, report);
    }
  }

  // 3. Units of the correspondence matched by NO legacy document (e.g. an empty space): the
  // target registry is CREATED from the validated correspondence (chef decision — a space
  // must never be left seed-only); the French names come from the validated table.
  const createdIds = new Map<string, string>(); // code → new id (correspondence-created units)
  for (const code of plan.unusedCorrespondence) {
    const line = UNIT_CORRESPONDENCE.find((l) => l.code === code) as (typeof UNIT_CORRESPONDENCE)[number];
    const artifactId = `CODE_${code}`;
    const existing = correspondence.get(artifactId);
    const newId = existing ?? (await freeId(store, 'UNT', taken));
    createdIds.set(code, newId);
    if (!existing) await persistCorrespondence(store, artifactId, newId, report);
    if (!(await store.get('units', newId))) {
      const target: TargetUnit = {
        id: newId,
        code: line.code,
        ...(line.symbol ? { symbol: line.symbol } : {}),
        ...(line.dimension ? { dimension_id: dimIds.get(line.dimension) } : {}),
        ...(line.baseFactor !== null ? { base_factor: line.baseFactor } : {}),
        is_active: true,
      };
      await store.put('units', newId, target as unknown as Record<string, unknown>);
      report.unitsConverted++;
      await writeTranslations(store, newId, { ...target, label: line.nameFr } as unknown as UnitInfo, report);
    }
    usedCodes.add(code);
  }

  // 4. Already-migrated units are left untouched (never regenerated, never rewritten).

  // 5. Base links (pass 2): the dimension's base unit — GRAM for MASS, MILLILITER for VOLUME
  // (legacy conversions AND correspondence creations both provide it).
  // The MATCH-based link wins: a code whose base unit came from a converted legacy document is
  // NEVER overwritten by the correspondence-creation branch (whose `createdIds` has no entry for
  // a code already consumed by a match — an `undefined` value would erase a valid link).
  const baseByCode = new Map<string, string>();
  for (const entry of plan.matches.filter((match) => match.target.isBase))
    baseByCode.set(entry.target.dimension as string, unitIds.get(entry.unit_id) as string);
  for (const baseLine of UNIT_CORRESPONDENCE.filter((line) => line.isBase && usedCodes.has(line.code))) {
    const createdId = createdIds.get(baseLine.code);
    if (createdId && baseLine.dimension && !baseByCode.has(baseLine.dimension))
      baseByCode.set(baseLine.dimension, createdId);
  }
  for (const code of ['MASS', 'VOLUME'] as const) {
    const baseId = baseByCode.get(code);
    if (!baseId) {
      report.integrityProblems.push(`no base unit for ${code}`);
      continue;
    }
    const dimId = dimIds.get(code) as string;
    const dim = (await store.get('unit_dimensions', dimId)) as Record<string, unknown> | null;
    if (dim && dim.base_unit_id !== baseId) {
      await store.put('unit_dimensions', dimId, { ...dim, base_unit_id: baseId });
    }
  }

  // 6. Rewrite the ingredient purchase references through the correspondence.
  for (const ingredientId of await store.ids('ingredients')) {
    const doc = (await store.get('ingredients', ingredientId)) as Record<string, unknown> | null;
    if (!doc || doc.deleted === true) continue;
    const old = doc.default_purchase_unit_id;
    if (typeof old !== 'string' || !unitIds.has(old)) continue;
    await store.transact('ingredients', ingredientId, (current) => ({
      next: { ...(current as Record<string, unknown>), default_purchase_unit_id: unitIds.get(old) },
      result: null,
    }));
  }

  // 7. Verify, THEN remove the converted legacy documents (the backup is the recovery point).
  for (const [oldId, newId] of unitIds) {
    const fresh = await store.get('units', newId);
    if (!fresh || fresh.deleted === true) {
      report.integrityProblems.push(`converted unit missing: ${oldId} → ${newId}`);
      continue; // never remove an original whose conversion could not be verified
    }
    const legacyDoc = await store.get('units', oldId);
    if (legacyDoc && legacyDoc.deleted !== true) {
      await store.put('units', oldId, { ...legacyDoc, deleted: true });
      report.legacyDocsRemoved++;
    }
  }

  // 8. Integrity: every dimension link resolvable, every converted unit resolvable.
  const verifiedDimensions = new Set<string>();
  for (const code of ['MASS', 'VOLUME'] as const) {
    const dim = (await store.get('unit_dimensions', dimIds.get(code) as string)) as Record<string, unknown> | null;
    if (!dim || typeof dim.base_unit_id !== 'string' || !(await store.get('units', dim.base_unit_id))) {
      report.integrityProblems.push(`dimension ${code}: base unit link broken`);
      continue;
    }
    verifiedDimensions.add(code);
  }
  // 8 bis. The legacy DIMENSION documents of the M1 era (`mass`/`volume`, localized labels)
  // are retired ONLY after their target replacement is verified (audit D m6 — verify first,
  // tombstone second, the backup is the recovery point; the strict client ignores them
  // anyway, the server consumers must not keep reading them). A dimension whose link could
  // not be verified keeps its legacy document (never removed unverified).
  for (const id of await store.ids('unit_dimensions')) {
    const code = id === 'mass' ? 'MASS' : id === 'volume' ? 'VOLUME' : null;
    if (!code || !verifiedDimensions.has(code)) continue;
    const doc = (await store.get('unit_dimensions', id)) as Record<string, unknown> | null;
    if (!doc || doc.deleted === true) continue;
    await store.put('unit_dimensions', id, { ...doc, deleted: true });
    report.legacyDimensionsRemoved++;
  }
  for (const [, newId] of unitIds) {
    if (!(await store.get('units', newId))) report.integrityProblems.push(`unit missing: ${newId}`);
  }

  return report;
}
