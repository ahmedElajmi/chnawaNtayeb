import { DesiredStockState, StockEntryState, StockRepository, StockRepositoryError } from '../../stock/stockRepository';

/**
 * In-memory implementation of the stock port — the reference contract implementation of
 * the socle (same role as the memory DataStore for the storage contract): tests run on it
 * without a database, and a local run without MySQL config degrades to it only through an
 * EXPLICIT choice, never a silent fallback (the routes answer 503 when no repository is
 * wired at all).
 *
 * It reproduces the adapter contract exactly: final-state PUT (create or replace),
 * no-op PUT keeps `updated_at`, idempotent DELETE, optional referential existence checks
 * (the real referential enforcement lives in the MySQL FKs — here it is simulated when a
 * known set is provided, for the FK-scenario tests).
 */

export interface MemoryStockReferentials {
  /** When provided, a PUT whose ingredient is absent is refused (unknown-ingredient). */
  ingredientIds?: ReadonlySet<string>;
  /** When provided, a PUT whose unit is absent is refused (unknown-unit). */
  unitIds?: ReadonlySet<string>;
}

export function createMemoryStockRepository(referentials: MemoryStockReferentials = {}): StockRepository {
  interface Row extends StockEntryState {
    user_id: string;
  }
  const rows = new Map<string, Row>();
  const key = (userId: string, ingredientId: string): string => `${userId}\u0000${ingredientId}`;

  const asState = (row: Row): StockEntryState => {
    const { user_id: _user, ...state } = row;
    return state;
  };

  return {
    async list(userId) {
      return [...rows.values()]
        .filter((row) => row.user_id === userId)
        .sort((a, b) => a.ingredient_id.localeCompare(b.ingredient_id))
        .map(asState);
    },
    async get(userId, ingredientId) {
      const row = rows.get(key(userId, ingredientId));
      return row ? asState(row) : null;
    },
    async put(userId, ingredientId, desired: DesiredStockState) {
      if (referentials.ingredientIds && !referentials.ingredientIds.has(ingredientId)) {
        throw new StockRepositoryError('unknown-ingredient');
      }
      const quantity = desired.quantity === undefined || desired.quantity === null ? null : desired.quantity;
      const unitId = desired.unit_id === undefined || desired.unit_id === null ? null : desired.unit_id;
      if (unitId !== null && referentials.unitIds && !referentials.unitIds.has(unitId)) {
        throw new StockRepositoryError('unknown-unit');
      }
      const k = key(userId, ingredientId);
      const current = rows.get(k);
      const now = new Date().toISOString();
      if (current && current.quantity === quantity && current.unit_id === unitId) {
        return asState(current); // no-op (T-5): updated_at preserved
      }
      const state: Row = {
        user_id: userId,
        ingredient_id: ingredientId,
        quantity,
        unit_id: unitId,
        created_at: current?.created_at ?? now,
        updated_at: now,
      };
      rows.set(k, state);
      return asState(state);
    },
    async delete(userId, ingredientId) {
      rows.delete(key(userId, ingredientId)); // idempotent (T-4)
    },
  };
}
