/**
 * The Authentication ports (GO U2): TypeScript only, no SQL, no driver, no crypto. The
 * adapters (memory reference, MySQL) are the only places that know the storage.
 *
 * Contract notes:
 * - every token travels as the OPAQUE value at the edge; only its SHA-256 hash reaches a
 *   port (`tokenHash`) — a leaked database reveals no usable token;
 * - token consumption is ATOMIC (usage unique): two concurrent consumptions of the same
 *   token, exactly one succeeds;
 * - the lockout accounting is ATOMIC (one statement / row lock): N concurrent failures
 *   count exactly N;
 * - pending tokens are replaced atomically (a new demand revokes the previous ones);
 * - sessions are revocable individually or per user, the CURRENT session explicitly
 *   excluded when provided (and only when still valid — the adapter checks it).
 */

import type {
  AuthenticationRecord,
  EmailTokenPurpose,
  EmailTokenRecord,
  PasswordTokenRecord,
  SecuritySettings,
  SessionRecord,
} from '@/core/authentication';
import type { User } from '@/core/user';

/** Credentials of one account (1:1 with users). */
export interface AuthenticationRepository {
  get(userId: string): Promise<AuthenticationRecord | null>;
  /** The credentials row, created in the same transaction as the user (registration,
   *  bootstrap) — the adapter composes the two inserts atomically. */
  create(userId: string, passwordPhc: string, now: number): Promise<void>;
  /** Atomic failure accounting: one locked row read, one update. Returns the fresh
   *  record (attempts and lock computed against the given settings). */
  recordFailure(userId: string, settings: SecuritySettings, now: number): Promise<AuthenticationRecord>;
  /** Success path: attempts reset, lock cleared, `users.last_login` stamped — one
   *  transaction. */
  recordSuccess(userId: string, now: number): Promise<void>;
  updatePassword(userId: string, passwordPhc: string, now: number): Promise<void>;
  /** Administrative unlock (U3, fail-closed): clears the lock and the failure counter.
   *  No-op when the account carries no credentials row. */
  unlockCredentials(userId: string, now: number): Promise<void>;
}

export interface SessionRepository {
  create(input: {
    tokenHash: string;
    userId: string;
    rememberMe: boolean;
    now: number;
    settings: SecuritySettings;
  }): Promise<SessionRecord>;
  findByHash(tokenHash: string): Promise<SessionRecord | null>;
  /** Amortized sliding renewal (bounded update frequency), never past the absolute. */
  touch(tokenHash: string, now: number, settings: SecuritySettings): Promise<SessionRecord | null>;
  /** Revokes one session; true when a live session was actually revoked. */
  revoke(tokenHash: string, now: number): Promise<boolean>;
  /** Revokes every live session of the user EXCEPT the given hash (the current one); the
   *  current one is preserved only when still valid. Returns the number revoked. */
  revokeAllForUser(userId: string, exceptTokenHash: string | null, now: number): Promise<number>;
}

export interface SecurityTokenRepository {
  /** Creates a pending e-mail token, atomically revoking the user's pending ones of the
   *  same purpose (one demand at a time). */
  createEmailToken(input: {
    tokenHash: string;
    userId: string;
    purpose: EmailTokenPurpose;
    newEmail?: string;
    now: number;
    settings: SecuritySettings;
  }): Promise<EmailTokenRecord>;
  findByEmailToken(tokenHash: string): Promise<EmailTokenRecord | null>;
  /** Atomic consumption: sets `used_at` only when live (not used/revoked/expired) —
   *  concurrent consumptions, exactly one winner. Null when the token is not consumable. */
  consumeEmailToken(tokenHash: string, now: number): Promise<EmailTokenRecord | null>;
  createPasswordToken(input: {
    tokenHash: string;
    userId: string;
    now: number;
    settings: SecuritySettings;
  }): Promise<PasswordTokenRecord>;
  /** Same replace-pending semantics for reset tokens (one demand at a time). */
  replacePendingPasswordToken(input: {
    tokenHash: string;
    userId: string;
    now: number;
    settings: SecuritySettings;
  }): Promise<PasswordTokenRecord>;
  findByPasswordToken(tokenHash: string): Promise<PasswordTokenRecord | null>;
  consumePasswordToken(tokenHash: string, now: number): Promise<PasswordTokenRecord | null>;
}

export interface SecuritySettingsRepository {
  /** The stored settings or the documented defaults when absent (cached until written). */
  get(): Promise<SecuritySettings>;
  save(settings: SecuritySettings): Promise<void>;
}

/** The e-mail delivery port (validated cadrage): one message, one recipient. The
 *  production transport is a separate decision (no SMTP imposed in U2). */
export interface MailSender {
  send(input: { to: string; subject: string; body: string }): Promise<void>;
}

/** The registration composition: the user row AND its credentials in ONE transaction —
 *  the account is never created without its credentials (invariant kept and reinforced). */
export interface RegistrationStore {
  registerAccount(input: {
    user: {
      userId: string;
      username: string;
      email: string;
      firstName: string;
      lastName: string;
      phone?: string;
      preferredLanguage: string;
      status: 'pending_verification' | 'active';
    };
    passwordPhc: string;
    now: number;
    /** U3 — the PRIVILEGED bootstrap opt-in (bootstrap-cli only): inside the same
     *  transaction, the adapter acquires the authorization anchor, verifies that NO
     *  active effective administrator exists (`super-admin-exists` otherwise — the
     *  account is NOT created), then finds-or-creates the system role BY PROPERTY and
     *  attaches it to the fresh account. The ordinary path never passes this field. */
    superAdmin?: { systemRoleName: string };
  }): Promise<User>;
}

/** Errors of the Authentication services (stable codes, the HTTP layer translates). */
export type AuthenticationErrorCode =
  | 'invalid-input'
  | 'invalid-credentials'
  | 'username-taken'
  | 'email-taken'
  | 'same-email'
  | 'same-username'
  | 'weak-password'
  | 'locked'
  | 'forbidden'
  | 'token-invalid'
  | 'unknown-user'
  | 'session-invalid'
  | 'storage-unavailable';

export class AuthenticationError extends Error {
  constructor(
    public code: AuthenticationErrorCode,
    /** Storage detail for the logs, never for the client. */
    public reason?: string
  ) {
    super(code);
  }
}
