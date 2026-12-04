/**
 * Field validations of the User domain. The e-mail, phone and language rules are REUSED
 * from the existing core modules (same rules, never redeclared — the project convention);
 * the name and username rules are specific to User.
 */

import { isValidEmail, normalizePhone } from '../accounts';
import { isLanguage, type Language } from '../shared/language';

export { isValidEmail, normalizePhone, isLanguage };
export type { Language };

/** Characters bound of a name part (first and last alike). */
export const NAME_LIMITS = { min: 1, max: 50 } as const;

/** Trimmed, non-empty, capped. Any visible character is allowed (accents, hyphens…). */
export function normalizeName(input: unknown): string {
  return typeof input === 'string' ? input.trim().slice(0, NAME_LIMITS.max) : '';
}

export function isValidName(value: unknown): boolean {
  const name = normalizeName(value);
  return name.length >= NAME_LIMITS.min;
}

/** The trimmed e-mail, lowercased — the ONLY spelling ever stored or compared. */
export function normalizeEmail(input: unknown): string {
  return typeof input === 'string' ? input.trim().toLowerCase() : '';
}

export function isValidUserEmail(value: unknown): boolean {
  return isValidEmail(normalizeEmail(value));
}

/** The E.164 phone (+216…), optional — an empty or absent value stays absent. */
export function normalizeUserPhone(input: unknown): string | undefined {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  return trimmed ? (normalizePhone(trimmed) ?? undefined) : undefined;
}

/** The preferred language: obligatory at registration, one of the app languages. */
export function normalizePreferredLanguage(input: unknown): string | null {
  return typeof input === 'string' && isLanguage(input.trim()) ? input.trim() : null;
}
