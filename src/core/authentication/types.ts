/**
 * The Authentication domain model (validated cadrage): distinct from User, conceptual 1:1.
 * User carries the identity; Authentication carries the credentials and the security of
 * authentication. Username/password in this first version, no multi-provider. All instants
 * are ISO 8601 strings set by the server (UTC), as everywhere in the project.
 */

import type { Instant } from '../user/types';

export interface AuthenticationRecord {
  userId: string;
  /** PHC string (argon2id) — the algorithm travels inside the string, never a setting. */
  passwordPhc: string;
  failedAttempts: number;
  /** Time-lock of the account (auto-unlock mode); null when not locked. */
  lockedUntil?: Instant;
  updatedAt: Instant;
}

export interface SessionRecord {
  /** SHA-256 hex of the opaque token — the token itself is NEVER stored. */
  tokenHash: string;
  userId: string;
  rememberMe: boolean;
  createdAt: Instant;
  lastSeenAt: Instant;
  /** Idle expiry — recomputed (amortized) on activity, bounded by the absolute. */
  expiresAt: Instant;
  /** Absolute expiry — written once at creation, never recomputed. */
  absoluteExpiresAt: Instant;
  revokedAt?: Instant;
}

export type EmailTokenPurpose = 'verify' | 'change';

export interface EmailTokenRecord {
  tokenHash: string;
  userId: string;
  purpose: EmailTokenPurpose;
  /** Only a 'change' token carries the candidate address; it never lives in `users`
   *  before the transactional confirmation. */
  newEmail?: string;
  expiresAt: Instant;
  usedAt?: Instant;
  revokedAt?: Instant;
}

export interface PasswordTokenRecord {
  tokenHash: string;
  userId: string;
  expiresAt: Instant;
  usedAt?: Instant;
  revokedAt?: Instant;
}

/** Security parameters (A-4/A-5): configurable business values with documented INITIAL
 *  defaults — never definitive business decisions; the cryptographic parameters are NOT
 *  exposed here (argon2id constants in code). */
export interface SecuritySettings {
  sessionInactivityMinutes: number;
  sessionAbsoluteHours: number;
  sessionRememberDays: number;
  lockoutMaxAttempts: number;
  lockoutMinutes: number;
  lockoutAutoUnlock: boolean;
  emailTokenTtlMinutes: number;
  passwordTokenTtlMinutes: number;
  /** Password policy business parameters (configurable in base, cadrage § 3.2). */
  minPasswordLength: number;
  requireDigit: boolean;
  requireUppercase: boolean;
  requireSpecial: boolean;
  updatedAt: Instant;
}

/** The documented INITIAL values (settings singleton when absent). */
export const DEFAULT_SECURITY_SETTINGS: Omit<SecuritySettings, 'updatedAt'> = {
  sessionInactivityMinutes: 60,
  sessionAbsoluteHours: 24,
  sessionRememberDays: 30,
  lockoutMaxAttempts: 5,
  lockoutMinutes: 30,
  lockoutAutoUnlock: true,
  emailTokenTtlMinutes: 24 * 60,
  passwordTokenTtlMinutes: 60,
  minPasswordLength: 8,
  requireDigit: false,
  requireUppercase: false,
  requireSpecial: false,
};
