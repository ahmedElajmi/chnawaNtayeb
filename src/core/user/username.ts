/**
 * The username rules (arbitrage A-3, GO U1 — validated): 3–32 characters, LOWERCASE
 * normalization at every write (the stored uniqueness is therefore case-insensitive by
 * construction), alphanumeric first and last characters, `[a-z0-9._-]` inside. The same
 * shape is enforced twice: here (core, business rule) and by the SQL CHECK of migration
 * `003_user` (defense in depth — the database refuses what the code would never send).
 */

export const USERNAME_LIMITS = { min: 3, max: 32 } as const;

/** The stored shape: one lowercase alphabet only, no leading/trailing separator. */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;

/** Trimmed and lowercased — the ONLY spelling ever stored or compared. */
export function normalizeUsername(input: unknown): string {
  return typeof input === 'string' ? input.trim().toLowerCase() : '';
}

export function isValidUsername(value: unknown): boolean {
  return typeof value === 'string' && USERNAME_PATTERN.test(value.trim().toLowerCase());
}

/** Whether two spellings designate the same username (normalized comparison). */
export function sameUsername(a: string, b: string): boolean {
  return normalizeUsername(a) === normalizeUsername(b) && normalizeUsername(a) !== '';
}
