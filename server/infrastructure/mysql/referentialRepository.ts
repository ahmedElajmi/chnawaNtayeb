import type { Knex } from 'knex';
import { normalizeCursor, type ChangeCursor, type SyncCursor } from '../../storage/types';
import type { ContentCategory } from '@/core/categories';
import type { CountryRecord } from '@/core/accounts';
import type { LanguageRegistryDoc } from '@/core/i18n';
import { runInTransaction, type TransactionScope } from './transactions';
import { recordSyncChanges, readSyncJournalPage, syncJournalLastRevision } from './syncChanges';
import type { RelationalCollectionSource } from '../../referentials/referentialRepository';

/**
 * MySQL adapter of the referential domain (GO L1 — priority domain): the four shared
 * collections `recipe_categories` / `ingredient_categories` / `countries` / `languages`
 * leave the generic DataStore for their own tables (migration 008) and feed the SAME
 * change protocol through the relational journal (`syncChanges.ts`).
 *
 * Rules honored:
 * - EVERY write = one atomic transaction (business rows + journal revisions assigned
 *   under the sync_state FOR UPDATE lock) — a rolled-back write publishes nothing;
 * - the document arrives already parsed by the collection spec (the CORE is the rule
 *   source); the adapter re-shapes only, never re-decides; an FK violation (unknown
 *   parent, deleted country still referenced…) is translated to a 400, never a 500;
 * - the row keeps its own `revision` column (the revision assigned at its last write) so
 *   a coalesced delta always serves the CURRENT content with the revision the journal
 *   assigned — clients never see a stale revision attached to fresh content;
 * - localized names stay COLUMNS (arbitrage A1); regions are owned child rows (a country
 *   deletion cascades; nothing else references them); tree parents RESTRICT;
 * - the resume rule is the STRICT one, exactly like the generic DataStore: everything
 *   after the composite cursor { revision, id } (ordered by revision, then doc_id, so a
 *   tie of several ids resumes exactly). A cursor past the newest revision (an engine
 *   reset) answers empty and stays stale — same behavior as the existing engine, healed
 *   by the client's documented cache-bump/full-refresh mechanisms (retention 60 d > the
 *   client's 30 d full-refresh window, so normal absence never hits a purged row).
 */

const number = (value: unknown): number => Number(value ?? 0) || 0;

const CATEGORYselected_COLUMNS = [
  'name_fr',
  'name_derja',
  'name_ar',
  'name_derja_ar',
  'sort_order',
  'icon',
  'built_in',
] as const;

const categoryRowToDoc = (row: Record<string, unknown>): Record<string, unknown> => {
  const doc: Record<string, unknown> = {
    id: String(row.id),
    revision: number(row.revision),
    parent_id: row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    name_fr: String(row.name_fr ?? ''),
    name_derja: String(row.name_derja ?? ''),
    name_ar: String(row.name_ar ?? ''),
    order: number(row.sort_order),
  };
  if (row.name_derja_ar !== null && row.name_derja_ar !== undefined && row.name_derja_ar !== '') {
    doc.name_derja_ar = String(row.name_derja_ar);
  }
  if (row.icon !== null && row.icon !== undefined && row.icon !== '') doc.icon = String(row.icon);
  if (number(row.built_in) === 1) doc.built_in = true;
  return doc;
};

const languageRowToDoc = (row: Record<string, unknown>): Record<string, unknown> => ({
  id: String(row.code),
  code: String(row.code),
  direction: String(row.dir),
  is_active: number(row.is_active) === 1,
  order: number(row.sort_order),
  revision: number(row.revision),
});

/** An FK violation inside a referential write is a malformed request for the routes
 *  (unknown parent referenced…): translated to a 400, never a 500. */
export const asReferentialWriteError = (error: unknown): unknown => {
  const driver = error as { code?: string; errno?: number } | null | undefined;
  const fkViolation =
    driver?.code === 'ER_NO_REFERENCED_ROW_2' ||
    driver?.code === 'ER_ROW_IS_REFERENCED_2' ||
    driver?.errno === 1451 ||
    driver?.errno === 1452;
  if (fkViolation) {
    const shapeError = new Error('invalid_document') as Error & { code?: string };
    shapeError.code = 'invalid_document';
    return shapeError;
  }
  return error;
};

export function createMysqlReferentialCollection(
  db: Knex,
  name: 'recipe_categories' | 'ingredient_categories' | 'countries' | 'languages'
): RelationalCollectionSource {
  const scope: TransactionScope = runInTransaction(db);
  const isCountry = name === 'countries';
  const isCategory = name === 'recipe_categories' || name === 'ingredient_categories';

  /** Business rows of the given ids (columns shaped per collection). */
  const selectRows = async (ids: readonly string[]): Promise<Record<string, unknown>[]> => {
    if (isCountry) {
      return await db('countries').whereIn('id', ids).select('id', 'dial', 'enabled', 'postal_digits', 'revision');
    }
    if (isCategory) {
      return await db(name)
        .whereIn('id', ids)
        .select(
          'id',
          'parent_id',
          'name_fr',
          'name_derja',
          'name_ar',
          'name_derja_ar',
          'sort_order',
          'icon',
          'built_in',
          'revision'
        );
    }
    return await db(name).whereIn('code', ids).select('code', 'dir', 'is_active', 'sort_order', 'revision');
  };

  /** Maps one business row to its document; the country carries its regions (owned children). */
  const rowsToDocs = async (rows: readonly Record<string, unknown>[]): Promise<Record<string, unknown>[]> => {
    if (isCategory) return rows.map((row) => categoryRowToDoc(row));
    if (!isCountry) return rows.map((row) => languageRowToDoc(row));
    const countryIds = rows.map((row) => String(row.id));
    const regions = countryIds.length
      ? await db('country_regions').whereIn('country_id', countryIds).orderBy('region_id')
      : [];
    const grouped = new Map<string, Array<{ id: string; name_fr: string; name_ar: string }>>();
    for (const region of regions as unknown as Array<Record<string, unknown>>) {
      const country = String(region.country_id);
      const list = grouped.get(country) ?? [];
      list.push({
        id: String(region.region_id),
        name_fr: String(region.name_fr ?? ''),
        name_ar: String(region.name_ar ?? ''),
      });
      grouped.set(country, list);
    }
    return rows.map((row) => {
      const id = String(row.id);
      const doc: Record<string, unknown> = {
        id,
        revision: number(row.revision),
        dial: String(row.dial ?? ''),
        enabled: number(row.enabled) === 1,
        regions: grouped.get(id) ?? [],
      };
      if (row.postal_digits !== null && row.postal_digits !== undefined) doc.postal_digits = number(row.postal_digits);
      return doc;
    });
  };

  const source: RelationalCollectionSource = {
    async put(id, doc) {
      const now = new Date();
      try {
        return await scope(async (trx) => {
          // 1) The journal assigns the revision FIRST (row-locked, commit-ordered)…
          const recorded = await recordSyncChanges(trx, name, [{ id }], now);
          // 2) …then the business rows are written with exactly that revision: the two
          //    halves live and die in the same commit — the atomicity of the sync rule.
          if (isCountry) {
            const country = doc as unknown as CountryRecord;
            const row = {
              id,
              dial: country.dial,
              enabled: country.enabled,
              postal_digits: country.postal_digits ?? null,
              revision: recorded.to,
              updated_at: now,
            };
            const existing = await trx('countries').where({ id }).first('id');
            if (existing) await trx('countries').where({ id }).update(row);
            else await trx('countries').insert({ ...row, created_at: now });
            // The regions are owned children, replaced whole (small arrays, ≤ 500 rows).
            await trx('country_regions').where({ country_id: id }).delete();
            if (country.regions.length > 0) {
              await trx('country_regions').insert(
                country.regions.map((r) => ({
                  country_id: id,
                  region_id: String(r.id),
                  name_fr: r.name_fr,
                  name_ar: r.name_ar,
                }))
              );
            }
          } else if (isCategory) {
            const category = doc as unknown as ContentCategory;
            const row = {
              id,
              parent_id: category.parent_id ?? null,
              name_fr: category.name_fr,
              name_derja: category.name_derja,
              name_ar: category.name_ar,
              name_derja_ar: category.name_derja_ar ?? null,
              sort_order: category.order,
              icon: category.icon ?? null,
              built_in: category.built_in === true,
              revision: recorded.to,
              updated_at: now,
            };
            const existing = await trx(name).where({ id }).first('id');
            if (existing) await trx(name).where({ id }).update(row);
            else await trx(name).insert({ ...row, created_at: now });
          } else {
            const language = doc as unknown as LanguageRegistryDoc;
            const row = {
              code: language.code,
              dir: language.direction,
              is_active: language.is_active,
              sort_order: language.order,
              revision: recorded.to,
              updated_at: now,
            };
            const existing = await trx(name).where({ code: id }).first('code');
            if (existing) await trx(name).where({ code: id }).update(row);
            else await trx(name).insert({ ...row, created_at: now });
          }
          return recorded.to;
        });
      } catch (error) {
        throw asReferentialWriteError(error);
      }
    },

    async remove(id) {
      const now = new Date();
      try {
        return await scope(async (trx) => {
          const recorded = await recordSyncChanges(trx, name, [{ id, deleted: true }], now);
          // regions cascade with their country; languages key on `code`, not `id`
          if (isCountry || isCategory) await trx(name).where({ id }).delete();
          else await trx(name).where({ code: id }).delete();
          return recorded.to;
        });
      } catch (error) {
        throw asReferentialWriteError(error);
      }
    },

    async get(id) {
      const rows = await selectRows([id]);
      const docs = await rowsToDocs(rows);
      return docs[0] ?? null;
    },

    async ids() {
      const rows = isCountry
        ? await db('countries').select('id')
        : isCategory
          ? await db(name).select('id')
          : await db(name).select('code as id');
      return rows.map((r) => String(r.id));
    },

    async changes(cursor, limit) {
      const normalized = normalizeCursor(cursor);
      const last = await syncJournalLastRevision(db, name);
      const page = await readSyncJournalPage(db, name, { revision: normalized.revision, id: normalized.id }, limit);
      // THE coalescing rule: the journal rows arrive ordered by (revision, doc_id) and a
      // document's LAST row in the page is its state — a doc changed twice feeds once,
      // with the newest revision, a doc rewritten then removed feeds ONLY the tombstone.
      const status = new Map<string, { revision: number; deleted: boolean }>();
      for (const row of page.rows) {
        status.set(row.doc_id, { revision: row.revision, deleted: row.deleted });
      }
      const liveIds = [...status.entries()].filter(([, s]) => !s.deleted).map(([id]) => id);
      const docs = liveIds.length > 0 ? await rowsToDocs(await selectRows(liveIds)) : [];
      // A live id the content fetch could not resolve stays a tombstone (never a hole).
      const found = new Set(docs.map((item) => String(item.id)));
      for (const [id, state] of status) {
        if (!state.deleted && !found.has(id)) state.deleted = true;
      }
      const items: Record<string, unknown>[] = [...docs];
      for (const [id, state] of status) {
        if (state.deleted) items.push({ id, deleted: true, revision: state.revision });
      }
      // Deterministic delivery order: by the served revision, then the id.
      items.sort((a, b) => number(a.revision) - number(b.revision) || String(a.id).localeCompare(String(b.id)));
      // The composite cursor: exactly past the last delivered raw journal row — even when
      // the content was coalesced, the position comes from the raw rows only.
      const lastRow = page.rows[page.rows.length - 1];
      const cursorNext: SyncCursor | undefined =
        lastRow !== undefined ? { revision: lastRow.revision, id: lastRow.doc_id } : undefined;
      return {
        items,
        removedIds: [],
        revision: Math.max(last, normalized.revision),
        ...(cursorNext ? { cursor: cursorNext } : {}),
        ...(page.rows.length >= limit ? { more: true } : {}),
      };
    },

    findWhere: async (field, value, limit) => {
      // Tiny collections: a full read through the change feed + an in-memory equality —
      // the generic where endpoint's exact semantics, no dynamic query language invented.
      const allowed = isCountry
        ? ['dial', 'enabled']
        : isCategory
          ? ['parent_id', ...CATEGORYselected_COLUMNS]
          : ['direction', 'is_active'];
      if (!allowed.includes(field)) return [];
      const all: Record<string, unknown>[] = [];
      let cursor: ChangeCursor = 0;
      for (;;) {
        const page = await source.changes(cursor, 300);
        for (const item of page.items) all.push(item);
        if (!page.cursor || !page.more) break; // the feed answered everything it had
        cursor = page.cursor as ChangeCursor;
      }
      return all
        .filter((item) => !item.deleted && String((item as Record<string, unknown>)[field]) === value)
        .slice(0, limit);
    },
  };

  return source;
}

/** The registry of the four migrated referential collections (the app wires it once). */
export function createMysqlReferentialCollections(db: Knex): {
  recipe_categories: RelationalCollectionSource;
  ingredient_categories: RelationalCollectionSource;
  countries: RelationalCollectionSource;
  languages: RelationalCollectionSource;
} {
  return {
    recipe_categories: createMysqlReferentialCollection(db, 'recipe_categories'),
    ingredient_categories: createMysqlReferentialCollection(db, 'ingredient_categories'),
    countries: createMysqlReferentialCollection(db, 'countries'),
    languages: createMysqlReferentialCollection(db, 'languages'),
  };
}
