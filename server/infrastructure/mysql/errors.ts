/**
 * SQL error taxonomy of the socle Stock (Étape A conventions): MySQL engine errors are
 * classified ONCE, here, into the stable application codes the routes translate — the
 * domain and the routes never see a raw driver error (CLAUDE.md: an infrastructure
 * error is a code the interface translates).
 */

/** What a failed statement means at the application level. */
export type SqlErrorCode =
  /** The unique/primary constraint refused the write (e.g. second registration of an address). */
  | 'unique-conflict'
  /** A foreign key target does not exist (mapped by the caller to its business code:
   * 'unknown-ingredient', 'unknown-unit', 'unknown-user'…). */
  | 'unknown-referenced-row'
  /** A row is still referenced elsewhere (the RESTRICT rule of the stock FKs). */
  | 'referenced-row-locked'
  /** Lock contention: a clean lost race the caller may retry within the budget (≤ 3 rejeux). */
  | 'contention'
  /** Connection/configuration failure — never retried, surfaces as storage_unavailable. */
  | 'storage-unavailable'
  /** Anything else — surfaces as storage_unavailable with the detail logged, never raw. */
  | 'storage-error';

const CODES = {
  /** The mysql2 convention: `code` is the STRING ("ER_…") and `errno` the number — both
   *  spellings are matched, on whichever the current wrapper exposes (knex keeps both
   *  properties but rewrites `message` to the SQL statement, the text living in
   *  `sqlMessage`). */
  DUP_ENTRY: 'ER_DUP_ENTRY',
  NO_REFERENCED_ROW_2: 'ER_NO_REFERENCED_ROW_2',
  ROW_IS_REFERENCED_2: 'ER_ROW_IS_REFERENCED_2',
  LOCK_DEADLOCK: 'ER_LOCK_DEADLOCK',
  LOCK_WAIT_TIMEOUT: 'ER_LOCK_WAIT_TIMEOUT',
  ER_ACCESS_DENIED: 'ER_ACCESS_DENIED_ERROR',
  ER_BAD_DB_ERROR: 'ER_BAD_DB_ERROR',
  ER_CON_COUNT_ERROR: 'ER_CON_COUNT_ERROR',
  ER_HOST_NOT_PRIVILEGED: 'ER_HOST_NOT_PRIVILEGED',
} as const;

/** Numeric spellings of the same errors (the `errno` property). */
const ERRNOS = {
  DUP_ENTRY: 1062,
  NO_REFERENCED_ROW_2: 1452,
  ROW_IS_REFERENCED_2: 1451,
  LOCK_DEADLOCK: 1213,
  LOCK_WAIT_TIMEOUT: 1205,
  ER_ACCESS_DENIED: 1045,
  ER_BAD_DB_ERROR: 1049,
  ER_CON_COUNT_ERROR: 1040,
  ER_HOST_NOT_PRIVILEGED: 1130,
} as const;

/**
 * FK violation mapping (documented contract, applied by the repository adapter of Étape B):
 * 1452 (a referenced target does not exist) and 1451 (a row is still referenced) are
 * DISTINCT classes and must NEVER be conflated:
 * - 1452 → 'unknown-referenced-row' → the adapter translates per foreign key to the
 *   business code the API exposes: `unknown-ingredient` (stock_entries → ingredients),
 *   `unknown-unit` (stock_entries → units), `unknown-user` (stock_entries → users) —
 *   surfaced as HTTP 400 invalid-input by the route;
 * - 1451 → 'referenced-row-locked' → the RESTRICT rule refused a referential deletion
 *   (e.g. deleting an ingredient still owned in a stock) — surfaced as HTTP 409 by the
 *   route that attempts it (a future referential write path).
 * The mapping key is the MySQL message's constraint name (available on the error), never
 * a guess from the message text.
 */

/** Classifies one MySQL driver error, matched on BOTH spellings: the string `code`
 *  ("ER_…", the mysql2 convention) and the numeric `errno` (same meaning). */
export function classifySqlError(error: unknown): SqlErrorCode {
  const e = error as { code?: unknown; errno?: unknown } | null | undefined;
  const code = typeof e?.code === 'string' ? e.code : null;
  const errno = typeof e?.errno === 'number' ? e.errno : null;
  if (code === CODES.DUP_ENTRY || errno === ERRNOS.DUP_ENTRY) return 'unique-conflict';
  if (code === CODES.NO_REFERENCED_ROW_2 || errno === ERRNOS.NO_REFERENCED_ROW_2) return 'unknown-referenced-row';
  if (code === CODES.ROW_IS_REFERENCED_2 || errno === ERRNOS.ROW_IS_REFERENCED_2) return 'referenced-row-locked';
  if (code === CODES.LOCK_DEADLOCK || errno === ERRNOS.LOCK_DEADLOCK) return 'contention';
  if (code === CODES.LOCK_WAIT_TIMEOUT || errno === ERRNOS.LOCK_WAIT_TIMEOUT) return 'contention';
  if (
    code === CODES.ER_ACCESS_DENIED ||
    errno === ERRNOS.ER_ACCESS_DENIED ||
    code === CODES.ER_BAD_DB_ERROR ||
    errno === ERRNOS.ER_BAD_DB_ERROR ||
    code === CODES.ER_CON_COUNT_ERROR ||
    errno === ERRNOS.ER_CON_COUNT_ERROR ||
    code === CODES.ER_HOST_NOT_PRIVILEGED ||
    errno === ERRNOS.ER_HOST_NOT_PRIVILEGED
  ) {
    return 'storage-unavailable';
  }
  return 'storage-error';
}

/** The shared retry budget for contentions (same vocabulary as server/storage/conflicts.ts). */
export const TRANSACT_REJEUX = 3;

/**
 * Runs `work` within the shared contention budget: an error classified as contention
 * (deadlock, lock wait) is retried with a small backoff; past the budget it surfaces as
 * its classification — never a silent loss. Anything else fails immediately.
 *
 * RETRY-SAFETY CONTRACT (verified requirement, Étape A): a retried `work` RE-EXECUTES in
 * full (the transaction is re-opened per attempt). It is therefore only safe when the
 * work is IDEMPOTENT at the business level or fully atomic inside its own transaction —
 * every socle write satisfies this by design (PUT = final state; DELETE = idempotent 204).
 * A work that would perform a non-idempotent side effect outside its transaction (a
 * counter increment, an external notification) must NEVER be passed here: it would be
 * replayed after a contention. The retry re-runs the SAME arguments against the FRESH
 * state — it never replays a stale computation.
 */
export async function withContentionBudget<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (classifySqlError(error) !== 'contention' || attempt >= TRANSACT_REJEUX) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}
