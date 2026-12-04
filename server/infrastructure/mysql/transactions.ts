import type { Knex } from 'knex';

/**
 * Transaction convention of the socle Stock (Étape A): the ONLY place that touches
 * `knex.transaction`. Multi-statement writes run through `runInTransaction` — single
 * statements rely on the engine's implicit atomicity and need no wrapper.
 *
 * Conventions:
 * - isolation READ COMMITTED, set per connection pool at creation (the MySQL default
 *   REPEATABLE READ is deliberately not used: the socle writes final states and never
 *   relies on snapshot consistency across statements);
 * - a transaction body never performs I/O outside the transaction (no HTTP, no clock
 *   reads it could depend on for ordering);
 * - contentions (deadlock, lock wait) are classified and retried by `withContentionBudget`
 *   (errors.ts), keeping the shared ≤ 3 rejeux vocabulary of the storage layer — the retry
 *   contract applies ONLY to work that is idempotent at the business level or fully atomic
 *   in its transaction (see errors.ts: every socle write is, by design);
 * - a transaction body that throws rolls everything back — nothing is partially written;
 * - PERIMETER: one transaction = one business write (the state change of one entry, or a
 *   multi-row change of one operation). A transaction never spans an HTTP response, a
 *   client round-trip or an external side effect. Reads that a validation depends on
 *   (inter-table invariants) are taken INSIDE the transaction, under row locks when the
 *   invariant can be broken by a concurrent writer (revue 5 rule).
 */
export type TransactionScope = <T>(work: (trx: Knex.Transaction) => Promise<T>) => Promise<T>;

export function runInTransaction(db: Knex): TransactionScope {
  return async <T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> =>
    db.transaction(async (trx) => work(trx), { isolationLevel: 'read committed' });
}
