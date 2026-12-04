/**
 * The display name is ALWAYS derived from the first and last names (validated cadrage):
 * never authored text, never an independent field a user could set. The parts are assumed
 * normalized (trimmed, non-empty) — the derivation only joins them with one space.
 */

import { normalizeName } from './validation';

/** `first_name + ' ' + last_name`, derived at every write (creation and profile update). */
export function deriveDisplayName(firstName: unknown, lastName: unknown): string {
  return `${normalizeName(firstName)} ${normalizeName(lastName)}`.trim();
}
