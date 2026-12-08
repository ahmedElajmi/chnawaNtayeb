import type { Knex } from 'knex';
import type {
  ChangeCursor,
  CollectionName,
  CommitResult,
  DataStore,
  DirectoryPage,
  DirectoryQuery,
  StorageChanges,
  SyncCursor,
  TransactOutcome,
  WriteGuard,
} from './types';
import { normalizeCursor } from './types';
import { COLLECTIONS } from './collections';
import {
  assertCommitEnvelope,
  assertWritable,
  assertValidDocId,
  stripUndefined,
  DocumentValidationError,
} from './validation';
import { withTransactRetries, type SqlConflictClass } from './conflicts';

/**
 * MySQL implementation of the DataStore contract — the wave-1 reference engine (GO M1).
 *
 * The design answers the arbitrages the GO records:
 *   A-1  this file (same directory as the other adapters) is the single MySQL adapter;
 *   A-2  the MySQL world is a normalized relational store: four shared tables
 *        (storage_docs · storage_fields · storage_query · storage_revisions) whose rows
 *        carry TYPED columns (kind, val_text, val_num) — no JSON/JSONB column anywhere;
 *        a document materializes by reassembling its normalized rows (pre-order walk,
 *        object/array markers, per-segment paths). Unlike sqlStore (TEXT id + JSON blob)
 *        its violations are deliberately NOT carried over;
 *   A-3  only the fields DECLARED in QUERYABLE_FIELDS are queryable — assertQueryable
 *        throws before any scan, and the /where route turns the unmapped ones into a 400.
 *
 * The per-collection field map is the declarative mapping the GO asks for: equality,
 * prefix queries and guards read indexed relational columns, never document bodies.
 * M2/M3 progressively give the core domains their own bespoke repositories on the same
 * discipline (stock already runs its own).
 *
 * Revision semantics (contract): one commit = ONE revision per touched collection (tie
 * group), a strictly increasing per-collection sequence, no hole, no reuse. The sequence
 * lives in storage_revisions, updated inside the writing transaction — the classic
 * `MAX(revision)+1` proved unreliable under REPEATABLE READ (lot 1.4). A failed write
 * rolls its counter increment back with the whole transaction: no hole, no reuse. A lost
 * CAS or lock classifies through conflictClass(); the shared retry budget (conflicts.ts)
 * re-runs the pure operation over the fresh state.
 */

const DOCS_TABLE = 'storage_docs';
const FIELDS_TABLE = 'storage_fields';
const QUERY_TABLE = 'storage_query';
const SEQUENCE_TABLE = 'storage_revisions';

/** The four shared tables of the engine (the test fixture and ops tooling rely on the names). */
export const STORAGE_TABLES = [DOCS_TABLE, FIELDS_TABLE, QUERY_TABLE, SEQUENCE_TABLE] as const;

/**
 * The declarative query mapping (A-3): the ONLY fields of a collection an equality or
 * prefix query may target, with the value kind the indexed column must hold.
 */
const QUERYABLE_FIELDS: Record<string, Record<string, 'string' | 'number'>> = {
  users: { email: 'string', type: 'string' },
  email_index: { uid: 'string', taken: 'number' },
  recipes_versions: { item_id: 'string', version: 'number' },
  ingredients_versions: { item_id: 'string', version: 'number' },
  matching_settings_versions: { item_id: 'string', version: 'number' },
  review_settings_versions: { item_id: 'string', version: 'number' },
  recipes_workspace: { item_id: 'string', written_at: 'number' },
  ingredients_workspace: { item_id: 'string', written_at: 'number' },
  kitchen_history: { uid: 'string' },
};

/** True when (collection, field) is part of the declared MySQL query mapping (A-3). */
export const isQueryableField = (name: CollectionName, field: string): boolean =>
  QUERYABLE_FIELDS[name]?.[field] !== undefined;

const assertQueryable = (name: CollectionName, field: string): 'string' | 'number' => {
  const kind = QUERYABLE_FIELDS[name]?.[field];
  if (kind) return kind;
  throw new DocumentValidationError('invalid_document', `${name}.${field}: field not mapped for MySQL queries`);
};

const SEQUENCE_SEEDS = Object.values(COLLECTIONS)
  .map((spec) => `('${spec.name.replaceAll("'", '')}', 0)`)
  .join(', ');

/** Field kinds of the normalized rows (a document is a pre-order walk of these). */
const KIND_NULL = 0;
const KIND_STRING = 1;
const KIND_NUMBER = 2;
const KIND_BOOLEAN = 3;
const KIND_OBJECT = 4;
const KIND_ARRAY = 5;

interface FlatRow {
  /** Pre-order position inside the document (1-based; 0 is the reserved root sentinel). */
  ordinal: number;
  /** The ordinal of the parent container row; 0 = a root field of the document. */
  parent: number;
  /** Dotted path from the document root (array items carry their index as the last segment). */
  path: string;
  kind: number;
  val_text: string | null;
  val_num: number | null;
}

const ROOT = 0;

/** Flattens the (already sanitized) document body into the normalized pre-order rows. */
const flattenDoc = (body: Record<string, unknown>): FlatRow[] => {
  const rows: FlatRow[] = [];
  let ordinal = 0;
  const walk = (value: unknown, parent: number, path: string): void => {
    ordinal += 1;
    const self = ordinal;
    if (typeof value === 'string') {
      rows.push({ ordinal: self, parent, path, kind: KIND_STRING, val_text: value, val_num: null });
      return;
    }
    if (typeof value === 'number') {
      // The canonical TEXT form round-trips the exact JS number; the DOUBLE column exists
      // for indexed numeric equality only (declared fields are small integers today).
      rows.push({ ordinal: self, parent, path, kind: KIND_NUMBER, val_text: String(value), val_num: value });
      return;
    }
    if (typeof value === 'boolean') {
      rows.push({ ordinal: self, parent, path, kind: KIND_BOOLEAN, val_text: null, val_num: value ? 1 : 0 });
      return;
    }
    if (value === null) {
      rows.push({ ordinal: self, parent, path, kind: KIND_NULL, val_text: null, val_num: null });
      return;
    }
    if (Array.isArray(value)) {
      rows.push({ ordinal: self, parent, path, kind: KIND_ARRAY, val_text: null, val_num: null });
      value.forEach((item, index) => walk(item, self, `${path}.${index}`));
      return;
    }
    rows.push({ ordinal: self, parent, path, kind: KIND_OBJECT, val_text: null, val_num: null });
    for (const [key, child] of Object.entries(value as Record<string, unknown>))
      walk(child, self, path === '' ? key : `${path}.${key}`);
  };
  for (const [key, value] of Object.entries(body)) walk(value, ROOT, key);
  return rows;
};

interface FieldRow {
  ordinal: number | string;
  parent: number | string;
  path: string;
  kind: number;
  val_text: string | null;
  val_num: number | null;
}

/** Rebuilds the document body from its ordered normalized rows (the exact stored shape). */
const buildDocBody = (rawRows: FieldRow[]): Record<string, unknown> => {
  const rows = rawRows.map(normalizeRow);
  const root: Record<string, unknown> = {};
  const containers = new Map<number, unknown>();
  const byOrdinal = new Map<number, FieldRow>();
  for (const row of rows) byOrdinal.set(Number(row.ordinal), row);
  const attach = (parent: unknown, key: string, value: unknown): void => {
    if (Array.isArray(parent)) {
      const index = Number(key); // array items always carry a numeric segment by construction
      if (Number.isInteger(index)) parent[index] = value;
      return;
    }
    if (parent && typeof parent === 'object') (parent as Record<string, unknown>)[key] = value;
  };
  for (const row of rows) {
    const parentContainer = Number(row.parent) === ROOT ? root : (containers.get(Number(row.parent)) ?? null);
    if (!parentContainer) continue; // cannot happen on the write path; ignore defensively
    const parentPath = Number(row.parent) === ROOT ? '' : (byOrdinal.get(Number(row.parent))?.path ?? '');
    const key =
      Number(row.parent) === ROOT ? row.path : row.path.slice(parentPath.length > 0 ? parentPath.length + 1 : 0);
    if (row.kind === KIND_OBJECT) {
      const node: Record<string, unknown> = {};
      containers.set(Number(row.ordinal), node);
      attach(parentContainer, key, node);
      continue;
    }
    if (row.kind === KIND_ARRAY) {
      const node: unknown[] = [];
      containers.set(Number(row.ordinal), node);
      attach(parentContainer, key, node);
      continue;
    }
    const value =
      row.kind === KIND_STRING
        ? String(row.val_text ?? '')
        : row.kind === KIND_NUMBER
          ? Number(row.val_text ?? row.val_num ?? 0)
          : row.kind === KIND_BOOLEAN
            ? Number(row.val_num ?? 0) !== 0
            : null; // KIND_NULL
    attach(parentContainer, key, value);
  }
  return root;
};

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

/**
 * Creates the four shared tables when missing (deterministic, idempotent) and seeds one
 * sequence row per registered collection with `next = 0` (the first allocation yields 1).
 */
export async function ensureMysqlStorageSchema(db: Knex): Promise<void> {
  const has = async (table: string): Promise<boolean> => await db.schema.hasTable(table);
  if (!(await has(DOCS_TABLE))) {
    await db.raw(`CREATE TABLE ${DOCS_TABLE} (
      collection VARCHAR(64) NOT NULL,
      doc_id VARBINARY(1500) NOT NULL,
      revision BIGINT UNSIGNED NOT NULL,
      deleted TINYINT(1) NOT NULL DEFAULT 0,
      updated_at VARCHAR(32) NOT NULL,
      PRIMARY KEY (collection, doc_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  }
  if (!(await has(FIELDS_TABLE))) {
    await db.raw(`CREATE TABLE ${FIELDS_TABLE} (
      collection VARCHAR(64) NOT NULL,
      doc_id VARBINARY(1500) NOT NULL,
      ordinal BIGINT UNSIGNED NOT NULL,
      parent BIGINT UNSIGNED NOT NULL,
      path TEXT NOT NULL,
      kind TINYINT UNSIGNED NOT NULL,
      val_text MEDIUMTEXT NULL,
      val_num DOUBLE NULL,
      PRIMARY KEY (collection, doc_id, ordinal)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  }
  if (!(await has(QUERY_TABLE))) {
    await db.raw(`CREATE TABLE ${QUERY_TABLE} (
      collection VARCHAR(64) NOT NULL,
      field VARCHAR(64) NOT NULL,
      str_value MEDIUMTEXT COLLATE utf8mb4_bin NULL,
      num_value DOUBLE NULL,
      doc_id VARBINARY(1500) NOT NULL,
      PRIMARY KEY (collection, field, doc_id),
      KEY storage_query_lookup (collection, field, str_value(191))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  }
  if (!(await has(SEQUENCE_TABLE))) {
    await db.raw(`CREATE TABLE ${SEQUENCE_TABLE} (
      collection VARCHAR(64) NOT NULL,
      next BIGINT UNSIGNED NOT NULL,
      PRIMARY KEY (collection)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
  }
  await db.raw(`INSERT IGNORE INTO ${SEQUENCE_TABLE} (collection, next) VALUES ${SEQUENCE_SEEDS}`);
}

/**
 * Deterministic wipe of the engine's tables + reseed of the sequence rows (test tooling:
 * the fixture and the 2-pool contention suite run their straggler retry around this).
 */
export async function resetMysqlStorageTables(db: Knex): Promise<void> {
  await db.raw(`DELETE FROM ${FIELDS_TABLE}`);
  await db.raw(`DELETE FROM ${QUERY_TABLE}`);
  await db.raw(`DELETE FROM ${DOCS_TABLE}`);
  await db.raw(`DELETE FROM ${SEQUENCE_TABLE}`);
  await db.raw(`INSERT IGNORE INTO ${SEQUENCE_TABLE} (collection, next) VALUES ${SEQUENCE_SEEDS}`);
}

/* ------------------------------------------------------------------ */
/* The engine                                                          */
/* ------------------------------------------------------------------ */

/** A guarded batch whose guard no longer holds: a clean lost race, not a storage failure. */
class GuardConflict extends Error {}

/** The row changed since the transaction read it: the attempt retries over the fresh state. */
class TransactConflict extends Error {}

/** The named conflict classes (server/storage/conflicts.ts) from the MySQL error shapes. */
const conflictClass = (error: unknown): SqlConflictClass | null => {
  if (error instanceof TransactConflict) return 'cas_lost';
  const e = error as { code?: string; message?: string } | undefined;
  const message = e?.message ?? '';
  if (
    e?.code === 'ER_LOCK_DEADLOCK' ||
    e?.code === 'ER_LOCK_WAIT_TIMEOUT' ||
    /deadlock found|lock wait timeout/i.test(message)
  ) {
    return 'lock_lost';
  }
  if (e?.code === 'ER_DUP_ENTRY' || /duplicate entry/i.test(message)) return 'unique_lost';
  return null;
};

/** `id` and `revision` belong to storage: they never persist inside the document body. */
const withoutOwnFields = (doc: Record<string, unknown>): Record<string, unknown> => {
  const clean = { ...doc };
  delete clean.id;
  delete clean.revision;
  return clean;
};

const toVarbinary = (id: string): Buffer => Buffer.from(id, 'utf8');

/** Allocates the collection's next revision (the counter row is updated in-transaction;
 * a rollback undoes the increment too: no hole, no reuse, strictly increasing). */
const nextRevision = async (trx: Knex.Transaction, name: CollectionName): Promise<number> => {
  await trx.raw(`UPDATE ${SEQUENCE_TABLE} SET next = next + 1 WHERE collection = ?`, [name]);
  const rows = (await trx.raw(`SELECT next FROM ${SEQUENCE_TABLE} WHERE collection = ?`, [name]))[0] as Array<{
    next: number | string;
  }>;
  const seeded = rows[0];
  if (seeded) return Number(seeded.next);
  // No sequence row (registry entry added after the schema): claim it at 1. A concurrent
  // claimant conflicts on the primary key → the batch retries.
  await trx.raw(`INSERT INTO ${SEQUENCE_TABLE} (collection, next) VALUES (?, 1)`, [name]);
  return 1;
};

interface DocRow {
  doc_id: Buffer;
  revision: number | string;
  /** Normalized 0/1 by docRow (mysql2 answers TINYINT columns as strings). */
  deleted: number;
}

/** mysql2 answers the numeric columns as strings: every row is normalized once on read. */
const normalizeRow = <T extends { ordinal: number | string; parent: number | string; kind: number | string }>(
  row: T
): T => ({
  ...row,
  ordinal: Number(row.ordinal),
  parent: Number(row.parent),
  kind: Number(row.kind),
});

/** Writes the normalized field rows and the declared index rows of one document body.
 * The inserts are CHUNKED: a full-caps kitchen document flattens to tens of thousands of
 * rows, far beyond one statement's placeholder ceiling — a giant single insert is the
 * known failure mode of exactly the legitimate C1 payload the transport suite pushes. */
const FIELD_INSERT_CHUNK = 500;
const writeBodyRows = async (
  trx: Knex.Transaction,
  name: CollectionName,
  doc_id: Buffer,
  body: Record<string, unknown>
): Promise<void> => {
  const rows = flattenDoc(body);
  if (rows.length > 0) {
    const fields = rows.map((row) => ({
      collection: name,
      doc_id,
      ordinal: row.ordinal,
      parent: row.parent,
      path: row.path,
      kind: row.kind,
      val_text: row.val_text,
      val_num: row.val_num,
    }));
    for (let i = 0; i < fields.length; i += FIELD_INSERT_CHUNK) {
      await trx(FIELDS_TABLE).insert(fields.slice(i, i + FIELD_INSERT_CHUNK));
    }
  }
  const declared = QUERYABLE_FIELDS[name];
  const indexRows: Array<Record<string, unknown>> = [];
  for (const [field, kind] of Object.entries(declared ?? {})) {
    const value = body[field];
    if (kind === 'string' && typeof value === 'string') {
      indexRows.push({ collection: name, field, str_value: value, num_value: null, doc_id });
    } else if (kind === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      indexRows.push({ collection: name, field, str_value: null, num_value: value, doc_id });
    }
  }
  if (indexRows.length > 0) await trx(QUERY_TABLE).insert(indexRows);
};

export function createMysqlStore(db: Knex): DataStore {
  const docRow = async (
    scope: Knex.Transaction | Knex,
    name: CollectionName,
    id: string,
    lock: '' | ' FOR UPDATE' = ''
  ): Promise<DocRow | undefined> => {
    const rows = (
      await scope.raw(
        `SELECT doc_id, revision, deleted FROM ${DOCS_TABLE} WHERE collection = ? AND doc_id = ?${lock}`,
        [name, toVarbinary(id)]
      )
    )[0] as Array<{ doc_id: Buffer; revision: number | string; deleted: number | string }>;
    const found = rows[0];
    if (!found) return undefined;
    return { ...found, deleted: Number(found.deleted) !== 0 ? 1 : 0 };
  };

  const loadDoc = async (
    scope: Knex.Transaction | Knex,
    name: CollectionName,
    id: string,
    revision: number,
    lock: '' | ' FOR SHARE' = ''
  ): Promise<Record<string, unknown>> => {
    const fieldRows = (
      await scope.raw(
        `SELECT ordinal, parent, path, kind, val_text, val_num FROM ${FIELDS_TABLE}
         WHERE collection = ? AND doc_id = ? ORDER BY ordinal ASC${lock}`,
        [name, toVarbinary(id)]
      )
    )[0] as FieldRow[];
    return { ...buildDocBody(fieldRows), id, revision };
  };

  const getDoc = async (
    scope: Knex.Transaction | Knex,
    name: CollectionName,
    id: string
  ): Promise<Record<string, unknown> | null> => {
    const row = await docRow(scope, name, id);
    if (!row) return null;
    // The memory blueprint (the contract reference) returns a {deleted: true} marker doc
    // through `get` unchanged: the field lives in the stored body. The feed (changes) is
    // where markers are delivered as removedIds, and page/findWhere never join them.
    return loadDoc(scope, name, id, Number(row.revision));
  };

  /** The guarded field of a document (a top-level numeric scalar; null when absent, deleted
   * or of another kind — the guard vocabulary only carries numbers). */
  /** The guarded field of a document (a top-level numeric scalar; null when absent, deleted
   * or of another kind — the guard vocabulary only carries numbers). The in-transaction use
   * is a LOCKING read: the guarded row serializes the rival batch attempt (a snapshot read
   * would let a stale batch overwrite a newer index — the lost-change it must prevent). */
  const rowGuardValue = async (
    scope: Knex.Transaction | Knex,
    guard: WriteGuard,
    lock: '' | ' FOR UPDATE' = ''
  ): Promise<number | null> => {
    const row = await docRow(scope, guard.name, guard.id, lock);
    if (!row || row.deleted) return null;
    const cells = (
      await scope.raw(`SELECT kind, val_text FROM ${FIELDS_TABLE} WHERE collection = ? AND doc_id = ? AND path = ?`, [
        guard.name,
        row.doc_id,
        guard.field,
      ])
    )[0] as Array<{ kind: number; val_text: string | null }>;
    const cell = cells[0];
    if (!cell) return null;
    if (Number(cell.kind) !== KIND_NUMBER) return null;
    return Number(cell.val_text ?? '0');
  };

  /** Insert-or-update of a document row + rebuild of its normalized and index rows.
   * The written shape is the sanitized one: `undefined` never reaches the provider. */
  const writeOne = async (
    trx: Knex.Transaction,
    name: CollectionName,
    id: string,
    raw: Record<string, unknown>,
    revision: number,
    insertOnly = false
  ): Promise<void> => {
    const clean = stripUndefined(raw) as Record<string, unknown>;
    const marker = clean.deleted === true;
    const body = withoutOwnFields(clean);
    const doc_id = toVarbinary(id);
    const existing = await docRow(trx, name, id);
    if (!existing) {
      // A plain insert: for a reservation claim this IS the atomic test-and-set — a
      // concurrent claimant makes this batch fail on the primary key (never overwrites).
      await trx.raw(
        `INSERT INTO ${DOCS_TABLE} (collection, doc_id, revision, deleted, updated_at) VALUES (?, ?, ?, ?, ?)`,
        [name, doc_id, revision, marker ? 1 : 0, new Date().toISOString()]
      );
    } else if (insertOnly) {
      throw Object.assign(new Error(`duplicate entry: ${name}/${id}`), { code: 'ER_DUP_ENTRY' });
    } else {
      await trx.raw(
        `UPDATE ${DOCS_TABLE} SET revision = ?, deleted = ?, updated_at = ? WHERE collection = ? AND doc_id = ?`,
        [revision, marker ? 1 : 0, new Date().toISOString(), name, doc_id]
      );
    }
    // Rebuild the normalized rows and the declared index rows from scratch for this id.
    // A deletion marker keeps its body rows too: the memory blueprint re-reads a marker
    // through `get` as {deleted: true} (the migrations rely on readable retirements).
    await trx.raw(`DELETE FROM ${FIELDS_TABLE} WHERE collection = ? AND doc_id = ?`, [name, doc_id]);
    await trx.raw(`DELETE FROM ${QUERY_TABLE} WHERE collection = ? AND doc_id = ?`, [name, doc_id]);
    await writeBodyRows(trx, name, doc_id, body);
  };

  const materializeFromRows = async (
    scope: Knex.Transaction | Knex,
    name: CollectionName,
    rowsIn: DocRow[]
  ): Promise<{ items: Record<string, unknown>[]; removedIds: string[] }> => {
    const items: Record<string, unknown>[] = [];
    const removedIds: string[] = [];
    const alive = rowsIn.filter((row) => Number(row.deleted) === 0);
    const bodies = new Map<string, Record<string, unknown>>();
    if (alive.length > 0) {
      const marks = alive.map(() => '?').join(', ');
      const fieldRows = (
        await scope.raw(
          `SELECT doc_id, ordinal, parent, path, kind, val_text, val_num FROM ${FIELDS_TABLE}
           WHERE collection = ? AND doc_id IN (${marks}) ORDER BY ordinal ASC`,
          [name, ...alive.map((row) => row.doc_id)]
        )
      )[0] as Array<FieldRow & { doc_id: Buffer }>;
      const grouped = new Map<string, FieldRow[]>();
      for (const row of fieldRows) {
        const id = Buffer.from(row.doc_id).toString('utf8');
        const list = grouped.get(id) ?? [];
        list.push(row);
        grouped.set(id, list);
      }
      for (const row of alive) {
        const id = Buffer.from(row.doc_id).toString('utf8');
        bodies.set(id, { ...buildDocBody(grouped.get(id) ?? []), id, revision: Number(row.revision) });
      }
    }
    for (const row of rowsIn) {
      if (Number(row.deleted) !== 0) {
        removedIds.push(Buffer.from(row.doc_id).toString('utf8'));
        continue;
      }
      const id = Buffer.from(row.doc_id).toString('utf8');
      const body = bodies.get(id);
      if (body) items.push(body);
      else removedIds.push(id);
    }
    return { items, removedIds };
  };

  return {
    /** Per-collection changes in contract order (revision, id): the single pagination
     * authority. SQL orders natively on the revision counter — the whole tie machinery
     * only exists for Firestore, whose real order sorts by the timestamp itself. */
    async changes(name, cursor: ChangeCursor, limit): Promise<StorageChanges> {
      const c = normalizeCursor(cursor);
      const inclusive = typeof cursor === 'object' && cursor.id === undefined; // resume at the whole revision
      const L = Math.max(1, limit);
      const hasId = c.id !== undefined;
      const cursorId = hasId ? toVarbinary(c.id as string) : null;
      const predicate = inclusive
        ? 'revision >= ?'
        : hasId
          ? '(revision > ? OR (revision = ? AND doc_id > ?))'
          : 'revision > ?';
      const params: Array<string | number | Buffer | null> = inclusive
        ? [name, c.revision]
        : hasId
          ? [name, c.revision, c.revision, cursorId]
          : [name, c.revision];
      let rows = (
        await db.raw(
          `SELECT doc_id, revision, deleted FROM ${DOCS_TABLE}
           WHERE collection = ? AND ${predicate} ORDER BY revision ASC, doc_id ASC LIMIT ${L}`,
          params
        )
      )[0] as DocRow[];
      // A revision's tie set (one commit's changes) is never cut: complete the last delivered
      // revision even past the limit — the limit is soft by contract.
      if (rows.length >= L && rows.length > 0) {
        const tieLast = rows[rows.length - 1];
        const rest = (
          await db.raw(
            `SELECT doc_id, revision, deleted FROM ${DOCS_TABLE}
             WHERE collection = ? AND revision = ? AND doc_id > ? ORDER BY doc_id ASC`,
            [name, Number(tieLast.revision), tieLast.doc_id]
          )
        )[0] as DocRow[];
        rows = [...rows, ...rest];
      }
      const { items, removedIds } = await materializeFromRows(db, name, rows);
      let revision = c.revision;
      let lastPosition: SyncCursor | undefined;
      for (const row of rows) {
        revision = Number(row.revision);
        lastPosition = { revision, id: Buffer.from(row.doc_id).toString('utf8') };
      }
      // `more` = a next call from the returned cursor would answer something (exact check)
      let more = false;
      if (lastPosition) {
        const remaining = (
          await db.raw(
            `SELECT doc_id FROM ${DOCS_TABLE} WHERE collection = ? AND (revision > ? OR (revision = ? AND doc_id > ?)) LIMIT 1`,
            [name, lastPosition.revision, lastPosition.revision, toVarbinary(lastPosition.id as string)]
          )
        )[0] as unknown[];
        more = remaining.length > 0;
      }
      return {
        items,
        removedIds,
        revision,
        ...(lastPosition ? { cursor: lastPosition } : {}),
        more,
      };
    },

    async get(name, id) {
      assertValidDocId(id);
      return getDoc(db, name, id);
    },

    async findFirst(name, field, value) {
      const kind = assertQueryable(name, field);
      const rows = (
        await db.raw(
          `SELECT q.doc_id FROM ${QUERY_TABLE} q
           JOIN ${DOCS_TABLE} d ON d.collection = q.collection AND d.doc_id = q.doc_id AND d.deleted = 0
           WHERE q.collection = ? AND q.field = ? AND ${kind === 'number' ? 'q.num_value = ?' : 'q.str_value = ?'}
           LIMIT 1`,
          [name, field, value]
        )
      )[0] as Array<{ doc_id: Buffer }>;
      const first = rows[0];
      if (!first) return null;
      return getDoc(db, name, Buffer.from(first.doc_id).toString('utf8'));
    },

    async findWhere(name, field, value, limit) {
      const kind = assertQueryable(name, field);
      const rows = (
        await db.raw(
          `SELECT q.doc_id FROM ${QUERY_TABLE} q
           JOIN ${DOCS_TABLE} d ON d.collection = q.collection AND d.doc_id = q.doc_id AND d.deleted = 0
           WHERE q.collection = ? AND q.field = ? AND ${kind === 'number' ? 'q.num_value = ?' : 'q.str_value = ?'}
           ORDER BY d.revision ASC LIMIT ${Math.max(1, limit)}`,
          [name, field, value]
        )
      )[0] as Array<{ doc_id: Buffer }>;
      const out: Record<string, unknown>[] = [];
      for (const row of rows) {
        const found = await getDoc(db, name, Buffer.from(row.doc_id).toString('utf8'));
        if (found) out.push(found);
      }
      return out;
    },

    async page(name, query: DirectoryQuery): Promise<DirectoryPage> {
      // The base relation is storage_docs; each declared filter JOINS its own index alias.
      // A filter-less page must answer from the documents (a collection without declared
      // query fields — units, translations, kitchen — pages ALL of its documents). The
      // bindings follow the SQL text: the join fields first, then the WHERE parts.
      const joinParams: Array<string | number | Buffer | null> = [];
      const filterParams: Array<string | number | Buffer | null> = [];
      const joins: string[] = [];
      const parts: string[] = [];
      if (query.where) {
        const kind = assertQueryable(name, query.where.field);
        joinParams.push(query.where.field);
        joins.push(`JOIN ${QUERY_TABLE} w ON w.collection = d.collection AND w.doc_id = d.doc_id AND w.field = ?`);
        filterParams.push(query.where.value);
        parts.push(kind === 'number' ? 'w.num_value = ?' : 'w.str_value = ?');
      }
      if (query.prefix) {
        // Only string values earn a prefix search (the contract's prefix query is string).
        assertQueryable(name, query.prefix.field);
        joinParams.push(query.prefix.field);
        joins.push(`JOIN ${QUERY_TABLE} p ON p.collection = d.collection AND p.doc_id = d.doc_id AND p.field = ?`);
        filterParams.push(query.prefix.value);
        parts.push('p.str_value >= ?');
        filterParams.push(`${query.prefix.value}\uf8ff`);
        parts.push('p.str_value <= ?');
      }
      const base = `FROM ${DOCS_TABLE} d ${joins.join(' ')} WHERE d.collection = ? AND d.deleted = 0${
        parts.length ? ` AND ${parts.join(' AND ')}` : ''
      }`;
      const params: Array<string | number | Buffer | null> = [...joinParams, name, ...filterParams];
      const after = query.after ? ' AND d.doc_id > ?' : '';
      const windowParams: Array<string | number | Buffer | null> = query.after
        ? [...params, toVarbinary(query.after)]
        : params;
      const rows = (
        await db.raw(
          `SELECT d.doc_id, d.revision ${base}${after} ORDER BY d.doc_id ASC LIMIT ${Math.max(1, query.limit)}`,
          windowParams
        )
      )[0] as Array<{ doc_id: Buffer; revision: number | string }>;
      const countRows = (await db.raw(`SELECT COUNT(*) AS total ${base}`, params))[0] as Array<{
        total: number | string;
      }>;
      const items: Record<string, unknown>[] = [];
      for (const row of rows) {
        const found = await getDoc(db, name, Buffer.from(row.doc_id).toString('utf8'));
        if (found) items.push(found);
      }
      const last = rows[rows.length - 1];
      return {
        items,
        total: Number(countRows[0]?.total ?? 0),
        nextCursor: rows.length >= Math.max(1, query.limit) && last ? Buffer.from(last.doc_id).toString('utf8') : null,
      };
    },

    async ids(name) {
      const rows = (await db.raw(`SELECT doc_id FROM ${DOCS_TABLE} WHERE collection = ?`, [name]))[0] as Array<{
        doc_id: Buffer;
      }>;
      return rows.map((row) => Buffer.from(row.doc_id).toString('utf8'));
    },

    async maxRevision(name) {
      const rows = (
        await db.raw(`SELECT MAX(revision) AS max FROM ${DOCS_TABLE} WHERE collection = ?`, [name])
      )[0] as Array<{ max: number | string | null }>;
      return Number(rows[0]?.max ?? 0) || 0;
    },

    async put(name, id, doc): Promise<number> {
      // The validated shape is the sanitized one: `undefined` never reaches the provider.
      // A lost write lock is retried within the shared budget (a single-document transaction
      // never returns a cas: only lock contention can conflict here).
      const clean = stripUndefined(doc) as Record<string, unknown>;
      assertWritable(name, id, clean);
      return withTransactRetries(
        async () =>
          db.transaction(async (trx) => {
            const revision = await nextRevision(trx, name);
            await writeOne(trx, name, id, clean, revision);
            return revision;
          }),
        (error) => conflictClass(error) === 'lock_lost'
      );
    },

    async remove(name, id): Promise<number> {
      assertWritable(name, id, { deleted: true });
      return withTransactRetries(
        async () =>
          db.transaction(async (trx) => {
            const revision = await nextRevision(trx, name);
            await writeOne(trx, name, id, { deleted: true }, revision);
            return revision;
          }),
        (error) => conflictClass(error) === 'lock_lost'
      );
    },

    async commit(ops, guard): Promise<CommitResult> {
      assertCommitEnvelope(ops);
      // A lost write lock is retried within the shared budget — the guard itself is re-read
      // at every attempt, so a retry never overrides a change the batch did not see. The
      // guard and uniqueness conflicts are NOT retried here: they come back as the contract's
      // `{ ok: false, conflict }` (the caller decides), or a clean storage error past budget.
      return withTransactRetries(
        async () => {
          try {
            const revision = await db.transaction(async (trx) => {
              let claimAbsentRow = false;
              if (guard) {
                const value = await rowGuardValue(trx, guard, ' FOR UPDATE');
                if (value !== guard.expected) throw new GuardConflict();
                // A reservation claims a row that does not exist at all with a plain insert (a
                // deleted row still exists: it comes back to life through the update, last
                // writer wins).
                claimAbsentRow = !(await docRow(trx, guard.name, guard.id));
              }
              // Every collection touched gets ONE revision shared by all its ops (one commit =
              // one moment of the collection's history — the tie set a cursor group covers).
              const revisions = new Map<CollectionName, number>();
              let max = 0;
              for (const op of ops) {
                if (!revisions.has(op.name)) revisions.set(op.name, await nextRevision(trx, op.name));
                const shared = revisions.get(op.name) as number;
                const isClaim = claimAbsentRow && !!guard && op.name === guard.name && op.id === guard.id;
                await writeOne(trx, op.name, op.id, op.doc, shared, isClaim);
                max = Math.max(max, shared);
              }
              return max;
            });
            return revision ? { ok: true, revision } : { ok: true, revision: 0 };
          } catch (error) {
            if (error instanceof GuardConflict) return { ok: false, conflict: true };
            // The batch failed after the guard was read: it may have lost a clean race (a
            // concurrent batch claimed the guarded row in between). The guard is read back
            // once more — when it no longer holds, the failure is a conflict, not a storage
            // error; otherwise it rethrows.
            if (guard) {
              const value =
                conflictClass(error) === 'unique_lost' || (await rowGuardValue(db, guard)) !== guard.expected;
              if (value) return { ok: false, conflict: true };
            }
            throw error;
          }
        },
        (error) => conflictClass(error) === 'lock_lost'
      );
    },

    async transact<T>(
      name: CollectionName,
      id: string,
      operation: (current: Record<string, unknown> | null) => TransactOutcome<T>
    ): Promise<T> {
      // One attempt = read, run the pure operation, claim the write — inside one transaction.
      // The claim is a compare-and-swap on the revision (the write only lands when the row is
      // still exactly what was read), so a contended attempt retries over the fresh state and
      // a read-merge-write can never overwrite a change it did not see. Same guarantee as the
      // automatic re-runs of a Firestore transaction; the operation being pure makes retries
      // safe. The retry budget is the shared one (conflicts.ts): initial attempt + 3 rejeux,
      // then a clean storage error.
      return withTransactRetries(
        () =>
          db.transaction(async (trx) => {
            // The read is a LOCKING read: the contenders serialize on the document row itself
            // (whoever holds the key lock writes first; the next contender re-reads the freshly
            // committed state — FOR UPDATE reads the latest committed, not the snapshot). The
            // fields follow with a shared lock so body and header see the same moment. After
            // such a read the compare-and-swap can no longer lose a race: it only detects the
            // abnormal (a concurrent statement in the same transaction's tail), which keeps
            // the retry budget reserved for genuine lock losses (deadlocks, wait timeouts).
            const row = await docRow(trx, name, id, ' FOR UPDATE');
            const current =
              row && !row.deleted ? await loadDoc(trx, name, id, Number(row.revision), ' FOR SHARE') : null;
            const outcome: TransactOutcome<T> = operation(current);
            if (outcome.next && outcome.next !== current) {
              const doc = withoutOwnFields(stripUndefined(outcome.next) as Record<string, unknown>);
              assertWritable(name, id, doc);
              const revision = await nextRevision(trx, name);
              if (!row) {
                // The row must still be absent: a plain insert (the primary key rejects a
                // concurrent claimant that took the row in between → unique_lost → retry).
                await writeOne(trx, name, id, doc, revision, true);
              } else {
                // The compare-and-swap on the read revision stays the conflict detector; the
                // counter increment rolls back with the whole transaction on a lost CAS.
                const result = (
                  await trx.raw(
                    `UPDATE ${DOCS_TABLE} SET revision = ?, deleted = ?, updated_at = ?
                     WHERE collection = ? AND doc_id = ? AND revision = ?`,
                    [
                      revision,
                      (doc as Record<string, unknown>).deleted === true ? 1 : 0,
                      new Date().toISOString(),
                      name,
                      toVarbinary(id),
                      Number(row.revision),
                    ]
                  )
                )[0] as unknown as { affectedRows?: number };
                if (Number(result.affectedRows ?? 0) === 0) throw new TransactConflict();
                const doc_id = toVarbinary(id);
                await trx.raw(`DELETE FROM ${FIELDS_TABLE} WHERE collection = ? AND doc_id = ?`, [name, doc_id]);
                await trx.raw(`DELETE FROM ${QUERY_TABLE} WHERE collection = ? AND doc_id = ?`, [name, doc_id]);
                await writeBodyRows(trx, name, doc_id, doc);
              }
            }
            return outcome.result;
          }),
        (error) => conflictClass(error) !== null
      );
    },
  };
}
