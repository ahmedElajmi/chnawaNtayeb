/**
 * The User repository PORT (validated GO U1): TypeScript only, no SQL, no driver — every
 * persistence technology answers this exact contract. The adapters (memory, MySQL) are the
 * only places that know the storage; the business rules live in `@/core/user`.
 *
 * Contract notes:
 * - EVERY method normalizes its username/e-mail input (trim + lowercase) — any spelling
 *   may arrive; the stored form is the normalized one (A-3: case-insensitive uniqueness);
 * - the validated shapes are the NORMALIZED ones (length, separators, e-mail shape); a
 *   value that stays invalid after normalization is refused with `invalid-input`;
 * - uniqueness (username, e-mail) is the storage's guarantee, mapped to stable codes —
 *   it holds including for soft-deleted accounts (the row stays).
 */

import type { User, UserCreation, UserProfilePatch, UserStatusValue } from '@/core/user';

/** Stable error codes of the port — the HTTP layer translates them (U5). */
export type UserRepositoryErrorCode =
  'invalid-input' | 'username-taken' | 'email-taken' | 'unknown-user' | 'storage-unavailable';

export class UserRepositoryError extends Error {
  constructor(
    public code: UserRepositoryErrorCode,
    /** The storage detail for the logs, never for the client. */
    public reason?: string
  ) {
    super(code);
  }
}

export type { User, UserCreation, UserProfilePatch, UserStatusValue };

export interface UserRepository {
  /** The profile by id, null when absent (a soft-deleted account is still a row). */
  get(userId: string): Promise<User | null>;
  findByUsername(username: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Creates the row with `created_at`/`updated_at` set by the server. Uniqueness
   *  conflicts are stable errors, races included. */
  create(input: UserCreation): Promise<User>;
  /** Replaces the editable identity fields (state-final PUT): the display name is
   *  re-derived from the first and last names. Null when the user is unknown. The
   *  username, the e-mail and the status are NOT part of a profile patch (U2/U4). */
  updateProfile(userId: string, patch: UserProfilePatch): Promise<User | null>;
  /** Applies one authorized socle transition (the core state machine decides); the
   *  timestamp of the change is server-side. Null when unknown;
   *  `invalid-input` on a forbidden transition. */
  setStatus(userId: string, to: UserStatusValue, now: number): Promise<User | null>;
  /** Replaces the username (normalized, unique — native constraint). `username-taken` on
   *  conflict, `invalid-input` on a non-normalizable value. */
  setUsername(userId: string, username: string, now: number): Promise<User | null>;
  /** Replaces the e-mail (normalized, unique — native constraint). `email-taken` on
   *  conflict — the transactional revalidation of the change-email flow (U2). */
  setEmail(userId: string, email: string, now: number): Promise<User | null>;
  /** The accounts directory page (backoffice, manager only — the U3 `content.manage`
   *  gate lives in the routes). The search matches a substring of the e-mail, the
   *  username or the display name (case-insensitive); the order is username ascending
   *  and the cursor is the LAST username of the previous page (keyset, stable); the
   *  total covers the whole filtered set. Soft-deleted accounts leave the directory.
   *  Portable: no engine-specific SQL in the contract. */
  pageUsers(input: {
    search: string;
    after: string | null;
    limit: number;
  }): Promise<{ items: User[]; total: number; nextCursor: string | null }>;
}
