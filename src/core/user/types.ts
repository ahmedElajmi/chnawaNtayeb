/**
 * The User domain model (validated by the chef, GO U1): ONE identity entity for every
 * account kind — clients, employees, administrators, future categories — never a
 * client/employee status code. The username is the login identifier, the e-mail is only
 * the address (verified separately, Authentication domain). `display_name` is always
 * DERIVED from the first and last names (never edited directly). Lifecycle states and
 * transitions are socle-level only; the Authentication (U2) and lifecycle workflows (U4)
 * build on top of them. Addresses belong to the autonomous Address domain (a separate
 * relation, never embedded here).
 */

/** The socle lifecycle states (U1). The pending-deletion block is NOT a state: it is the
 *  `deletion_requested_at` column plus a distinct request entity (arbitrage A-8, U4). */
export type UserStatusValue = 'pending_verification' | 'active' | 'disabled' | 'deleted';

/** ISO 8601 instant, set by the server (UTC). */
export type Instant = string;

export interface User {
  /** Stable technical identifier, independent from the username and the e-mail
   *  (`u-<base36>-<random>` — the generator and format existing in the project). */
  userId: string;
  /** Login identifier, normalized lowercase, unique (including after a soft delete). */
  username: string;
  /** Address, normalized lowercase, unique (including after a soft delete); verified
   *  separately by the Authentication domain. Never the login identifier. */
  email: string;
  firstName: string;
  lastName: string;
  /** Generated from the first and last names — never stored as authored text. */
  displayName: string;
  /** E.164 number (+216…), optional. */
  phone?: string;
  /** Explicitly selected at registration (obligatory), modifiable afterwards. */
  preferredLanguage: string;
  status: UserStatusValue;
  /** Set when the user asks for their deletion (the account is blocked at once); the
   *  confirmation or the rejection is a lifecycle decision (U4). Null otherwise. */
  deletionRequestedAt?: Instant;
  createdAt: Instant;
  updatedAt: Instant;
}

/** Creation input: every field is normalized and validated by the core before persistence. */
export interface UserCreation {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  phone?: string;
  preferredLanguage: string;
  status?: UserStatusValue;
  /** Injectable id (the storage generates one when absent — same format as the project). */
  userId?: string;
}

/** Profile patch: the fields a user may edit (identity only — the username and the e-mail
 *  changes are sensitive Authentication flows, U2; the address belongs to Address). */
export interface UserProfilePatch {
  firstName?: string;
  lastName?: string;
  /** null clears the phone; undefined leaves it untouched. */
  phone?: string | null;
  preferredLanguage?: string;
}
