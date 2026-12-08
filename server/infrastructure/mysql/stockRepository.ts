import type { Knex } from 'knex';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { classifySqlError, withContentionBudget } from './errors';
import { runInTransaction, type TransactionScope } from './transactions';
import { recordSyncChanges } from './syncChanges';
import { DesiredStockState, StockEntryState, StockRepository, StockRepositoryError } from '../../stock/stockRepository';

/**
 * MySQL adapter of the stock socle (Étape B). The ONLY place where the stock state meets
 * SQL: the routes and the port never see a driver, a table name or an engine error.
 *
 * Conventions honored (Étape A/B, evolution doc):
 * - DATETIME(3) UTC timestamps: instants are generated server-side (SOC-10) as JS Dates
 *   serialized in UTC by the pinned connection — `created_at` is written once, `updated_at`
 *   is regenerated ONLY on a real state change (no-op PUT keeps it, T-5);
 * - the no-op read and the write share one transaction with a row lock
 *   (SELECT … FOR UPDATE — revue 5 rule: the invariant "updated_at changes only on a real
 *   change" can be broken by a concurrent writer, so the comparison is made under lock);
 * - FK violations are translated BY CONSTRAINT NAME (errors.ts contract): 1452 on
 *   `stock_entries_ingredient_fk` → `unknown-ingredient`, on `stock_entries_unit_fk` →
 *   `unknown-unit`, on `stock_entries_user_fk` → `unknown-user` (HTTP 400); 1451 →
 *   `referenced-row-locked` (HTTP 409, a future referential write path); anything else
 *   surfaces as `storage-unavailable` (HTTP 503). Raw errors never escape;
 * - contentions retry within the shared budget (≤ 3): every socle write is idempotent
 *   by design (PUT = final state), the retry-safety contract is satisfied;
 * - RESTRICT: the adapter never deletes a referential row; the socle only writes
 *   `stock_entries`.
 */

const TABLE = 'stock_entries';

/** Maps one FK violation to the business code, keyed on the constraint name present in
 * the driver error. knex rewrites `message` to the SQL statement — the driver text lives
 * in `sqlMessage` (the constraint name token is read from there, never guessed). */
function fkCodeFrom(error: unknown): StockRepositoryError['code'] | null {
  const driver = error as { sqlMessage?: unknown; message?: unknown } | null | undefined;
  const message = String(driver?.sqlMessage ?? driver?.message ?? '');
  const match = /CONSTRAINT `([^`]+)` FAILS/.exec(message) ?? /CONSTRAINT `([^`]+)`/.exec(message);
  switch (match?.[1]) {
    case 'stock_entries_ingredient_fk':
      return 'unknown-ingredient';
    case 'stock_entries_unit_fk':
      return 'unknown-unit';
    case 'stock_entries_user_fk':
      return 'unknown-user';
    default:
      return null;
  }
}

/** Translates one caught engine error into the port's stable codes. */
function asRepositoryError(error: unknown): StockRepositoryError {
  if (error instanceof StockRepositoryError) return error;
  const classification = classifySqlError(error);
  if (classification === 'unknown-referenced-row') {
    return new StockRepositoryError(fkCodeFrom(error) ?? 'invalid-input');
  }
  return new StockRepositoryError('storage-unavailable', error instanceof Error ? error.message : undefined);
}

const rowToState = (row: {
  ingredient_id: string;
  /** From the database, DECIMAL arrives as a string; from the PUT input, as a number. */
  quantity: string | number | null;
  unit_id: string | null;
  created_at: Date;
  updated_at: Date;
}): StockEntryState => ({
  ingredient_id: row.ingredient_id,
  // DECIMAL comes back as a string (mysql2): the port exposes the number the PUT wrote.
  quantity: row.quantity === null ? null : Number(row.quantity),
  unit_id: row.unit_id,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

/** The stored representation of a desired quantity: DECIMAL(14,4) — the engine rounds
 * to 4 decimals, so the no-op comparison must run at the STORED precision (a repeated
 * identical PUT stays a no-op instead of chasing an unreachable exact float). */
const storedQuantityOf = (quantity: number): string => quantity.toFixed(4);

export function createMysqlStockRepository(db: Knex): StockRepository {
  const scope: TransactionScope = runInTransaction(db);

  return {
    async list(userId) {
      try {
        const rows = await db
          .select('ingredient_id', 'quantity', 'unit_id', 'created_at', 'updated_at')
          .from(TABLE)
          .where({ user_id: userId })
          .orderBy('ingredient_id');
        return rows.map(rowToState);
      } catch (error) {
        throw asRepositoryError(error);
      }
    },

    async get(userId, ingredientId) {
      try {
        const row = await db
          .select('ingredient_id', 'quantity', 'unit_id', 'created_at', 'updated_at')
          .from(TABLE)
          .where({ user_id: userId, ingredient_id: ingredientId })
          .first();
        return row ? rowToState(row) : null;
      } catch (error) {
        throw asRepositoryError(error);
      }
    },

    async put(userId, ingredientId, desired: DesiredStockState) {
      // Normalized final state: undefined → null (declared presence, SOC-6/§ 8.3).
      const quantity = desired.quantity === undefined || desired.quantity === null ? null : desired.quantity;
      const unitId = desired.unit_id === undefined || desired.unit_id === null ? null : desired.unit_id;
      try {
        return await withContentionBudget(() =>
          scope(async (trx) => {
            const current = await trx
              .select('quantity', 'unit_id', 'created_at', 'updated_at')
              .from(TABLE)
              .where({ user_id: userId, ingredient_id: ingredientId })
              .forUpdate();
            const row = current[0];
            const now = new Date(); // server-side instant (SOC-10), serialized in UTC
            if (
              row &&
              (quantity === null ? row.quantity === null : row.quantity === storedQuantityOf(quantity)) &&
              row.unit_id === unitId
            ) {
              // No-op (T-5): the desired state already holds — no write at all,
              // `updated_at` preserved.
              return rowToState({ ...row, ingredient_id: ingredientId });
            }
            if (row) {
              await trx(TABLE)
                .where({ user_id: userId, ingredient_id: ingredientId })
                .update({ quantity, unit_id: unitId, updated_at: now });
              // GO L1: the stock mutations feed the SAME relational journal (no second
              // synchronization): the change is published inside THIS transaction — a
              // rolled-back write never publishes, a committed write always did.
              await recordSyncChanges(trx, 'stock', [{ id: `${userId}:${ingredientId}`, scope: userId }], now);
              return rowToState({
                ingredient_id: ingredientId,
                quantity,
                unit_id: unitId,
                created_at: row.created_at,
                updated_at: now,
              });
            }
            await trx(TABLE).insert({
              user_id: userId,
              ingredient_id: ingredientId,
              quantity,
              unit_id: unitId,
              created_at: now,
              updated_at: now,
            });
            await recordSyncChanges(trx, 'stock', [{ id: `${userId}:${ingredientId}`, scope: userId }], now);
            return rowToState({
              ingredient_id: ingredientId,
              quantity,
              unit_id: unitId,
              created_at: now,
              updated_at: now,
            });
          })
        );
      } catch (error) {
        throw asRepositoryError(error);
      }
    },

    async delete(userId, ingredientId) {
      try {
        // Idempotent by design (T-4): deleting an absent entry removes nothing and
        // succeeds. GO L1: the deletion becomes a tombstone in the SAME relational
        // journal, inside one transaction — a dead device's absence is learnable by the
        // other devices exactly like a removal of a shared collection item.
        await withContentionBudget(() =>
          scope(async (trx) => {
            const removed = await trx(TABLE).where({ user_id: userId, ingredient_id: ingredientId }).delete();
            // A tombstone is published only when something actually disappeared: an
            // already-absent entry is idempotence, not a change to publish.
            if (Number(removed) > 0) {
              await recordSyncChanges(
                trx,
                'stock',
                [{ id: `${userId}:${ingredientId}`, scope: userId, deleted: true }],
                new Date()
              );
            }
          })
        );
      } catch (error) {
        throw asRepositoryError(error);
      }
    },
  };
}

/**
 * Environment wiring of the stock socle (server/app.ts): the MySQL adapter when the
 * environment CONFIGURES MySQL (both MYSQL_USER and MYSQL_DATABASE — a partial
 * configuration is a loud startup error through `readMysqlConfig`, never a silent
 * fallback); null when MySQL is not configured at all, and the routes degrade to
 * `storage_unavailable` exactly like a null DataStore elsewhere in the server.
 */
export function createStockRepositoryFromEnv(env: NodeJS.ProcessEnv = process.env): StockRepository | null {
  const configured = Boolean(env.MYSQL_USER?.trim() && env.MYSQL_DATABASE?.trim());
  if (!configured) return null;
  return createMysqlStockRepository(createMysqlConnection(readMysqlConfig(env)));
}
