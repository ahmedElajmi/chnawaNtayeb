/**
 * Centralized technical-identifier generation (chef-validated frame, 26/11):
 * `PREFIX_<20 random digits>` — Nano ID with the numeric alphabet `0123456789`
 * (CSPRNG: Node `crypto.randomBytes` / browser `crypto.getRandomValues`), per-entity
 * English prefix, stored as a string, NEVER sequential. One generation place: the core
 * owns the FORMAT and the prefixes; the randomness is INJECTED (pure domain: no clock,
 * no global RNG here). The storage guarantees uniqueness (document id / PRIMARY KEY) and
 * retries on a collision, with a bounded number of attempts.
 */

import { customAlphabet } from 'nanoid';

/** The numeric alphabet of every technical identifier (validated by the chef). */
export const ENTITY_ID_ALPHABET = '0123456789';

/** Fixed suffix length: 20 digits ≈ 66.4 bits of randomness (10²⁰ space). */
export const ENTITY_ID_SUFFIX_LENGTH = 20;

/** English prefixes, one per entity kind. `ING_`/`REC_` are RESERVED: the migration of
 *  the ingredient/recipe identifiers is a separate decision (F2 keeps them untouched).
 *  `STP_` (recipe STEPS) is distinct from `REC_` (the recipes themselves): a strict
 *  entity-kind distinction, decided by the chef (26/11, prefix correction). */
export const ENTITY_ID_PREFIXES = {
  unit: 'UNT',
  dimension: 'DIM',
  ingredientUnit: 'IUN',
  recipeStep: 'STP',
  translation: 'TRA',
  role: 'ROL',
  group: 'GRP',
  language: 'LNG',
} as const;

export type EntityPrefix = (typeof ENTITY_ID_PREFIXES)[keyof typeof ENTITY_ID_PREFIXES];

/** Shape of a generated identifier: `PREFIX_<digits>` (also validated by the rules). */
export const ENTITY_ID_PATTERN = /^[A-Z]{3}_[0-9]{20}$/;

/** Checks one identifier of a given prefix (exact prefix, exact suffix shape). */
export function isValidEntityId(prefix: string, id: string): boolean {
  return id.startsWith(`${prefix}_`) && ENTITY_ID_PATTERN.test(id);
}

/** One Nano ID suffix (20 digits, CSPRNG). Used by the default factory and by adapters. */
export const entityIdSuffix: () => string = customAlphabet(ENTITY_ID_ALPHABET, ENTITY_ID_SUFFIX_LENGTH);

/** The centralized factory: `UNT_583920174628391047`. Injectable everywhere the old
 *  `IdFactory` was (tests replace it with a deterministic stub). */
export const createEntityId: (prefix: EntityPrefix) => string = (prefix) => `${prefix}_${entityIdSuffix()}`;

/** Bounded retry on a storage-level collision: the adapter checks existence and calls
 *  this until an unused id is produced (the probability of needing a second try is
 *  negligible at the application's scale, but the guarantee is structural). */
export function generateUniqueEntityId(
  prefix: EntityPrefix,
  exists: (id: string) => boolean,
  random: () => string = entityIdSuffix,
  maxAttempts = 5
): string {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const id = `${prefix}_${random()}`;
    if (!exists(id)) return id;
  }
  throw new Error(`no-unique-id-after-${maxAttempts}-attempts`);
}
