/**
 * Port of the stock socle (Étape B — GO « Étape B Stock »): the current stock state of
 * one authenticated account, one row per (user, ingredient).
 *
 * Pure TypeScript contract — no SQL, no driver, no HTTP (the architecture guard keeps the
 * vendor inside the infrastructure adapters). The port speaks the validated socle model:
 * absence of a row = the ingredient is NOT in the stock (SOC-5); a row without quantity
 * (and without unit) = declared presence, unknown quantity (SOC-6); a known quantity is
 * strictly positive and always carries its unit (SOC-7). The owner is a parameter of every
 * call — the routes derive it from the authenticated session only (SOC-9), never from any
 * payload.
 *
 * Every business rule (quantity positivity, unit pairing) is validated in the CORE
 * (`checkStockQuantityUnit`, src/core/kitchen/entries.ts) and in the DATABASE constraints
 * (migration 002); the port transmits, it never re-decides. Error semantics are stable
 * codes (see `StockRepositoryError`), translated by the HTTP layer — a raw driver error
 * never escapes an adapter.
 */

/** The current state of one stock row (UTC server timestamps — SOC-10). */
export interface StockEntryState {
  ingredient_id: string;
  /** NULL = declared presence, unknown quantity (never 0, never negative). */
  quantity: number | null;
  /** Required exactly when `quantity` is not null (registry id, never a free label). */
  unit_id: string | null;
  created_at: string;
  updated_at: string;
}

/** The desired final state of one ingredient in one stock (the PUT payload, SOC-8). */
export interface DesiredStockState {
  /** undefined/null = declared presence. */
  quantity?: number | null;
  unit_id?: string | null;
}

/** Stable error codes of the port — the HTTP layer translates them (§ 8). */
export type StockRepositoryErrorCode =
  | 'invalid-input'
  | 'unknown-ingredient'
  | 'unknown-unit'
  /** The authenticated session's uid is absent from the `users` referential: until the
   *  referential is populated (GO distinct), every write of a real account is refused —
   *  the documented behavior (§ 12 ter f). */
  | 'unknown-user'
  | 'storage-unavailable';

export class StockRepositoryError extends Error {
  readonly code: StockRepositoryErrorCode;
  constructor(code: StockRepositoryErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'StockRepositoryError';
    this.code = code;
  }
}

export interface StockRepository {
  /** The whole current stock of one account, ordered by ingredient id. */
  list(userId: string): Promise<StockEntryState[]>;

  /** One entry, or null when the ingredient is not in the stock (SOC-5). */
  get(userId: string, ingredientId: string): Promise<StockEntryState | null>;

  /** Defines the FINAL state of one ingredient (create or replace, never add/subtract,
   *  SOC-8). Returns the resulting state; a no-op (identical current state) keeps
   *  `updated_at` unchanged (T-5). */
  put(userId: string, ingredientId: string, desired: DesiredStockState): Promise<StockEntryState>;

  /** Removes the entry. Idempotent by design (T-4): deleting an absent entry succeeds. */
  delete(userId: string, ingredientId: string): Promise<void>;
}
