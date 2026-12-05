import type { AuthenticationError } from '../ports';

/**
 * The MFA persistence PORT (pure TypeScript, no SQL, no driver): the same contract the
 * memory reference and the MySQL adapter implement. Storage is RECOVERYABLE-SECRET only
 * — the ciphertext boxes live here, the key lives in the deployment configuration
 * (never in the same table, never in this contract).
 *
 * Concurrency-critical operations are EXPLICITLY atomic:
 * - `consumeTimestep` (TOTP anti-replay) — one insert, PK conflict = replay;
 * - `consumeRecoveryCode` — one guarded update, one row;
 * - `consumeChallenge` — one guarded update (usage single-shot);
 * - `activateEnrollment` — the pending secret BECOMES the credential atomically.
 */

export interface MfaEnrollmentRecord {
  /** The SEALED pending secret (box format from `secretBox`). */
  secretBox: string;
  createdAt: number;
}

export interface MfaCredentialRecord {
  /** The SEALED confirmed secret. */
  secretBox: string;
  confirmedAt: number;
}

export interface MfaChallengeRecord {
  /** SHA-256 of the opaque challenge token (the raw token never reaches storage). */
  challengeHash: string;
  userId: string;
  /** `verify` = finalize a login; `enroll` = finish a first enrollment. */
  purpose: 'verify' | 'enroll';
  expiresAt: number;
  failures: number;
}

export interface MfaStepUpRecord {
  /** SHA-256 of the session token the proof is BOUND to (not the user alone). */
  sessionTokenHash: string;
  userId: string;
  verifiedAt: number;
}

export type MfaErrorCode = Extract<
  AuthenticationError['code'],
  'invalid-input' | 'invalid-credentials' | 'forbidden' | 'storage-unavailable'
>;

export class MfaError extends Error {
  constructor(public code: MfaErrorCode, _reason?: string) {
    super(code);
  }
}

export interface MfaRepository {
  // --- pending enrollment (secret not confirmed yet; a fresh start replaces it) ---
  putEnrollment(userId: string, record: MfaEnrollmentRecord, now: number): Promise<void>;
  getEnrollment(userId: string): Promise<MfaEnrollmentRecord | null>;

  /** Atomic promotion: the pending enrollment BECOMES the credential (one shot). When
   *  no pending enrollment exists, resolves to false and stores nothing. */
  activateEnrollment(userId: string, now: number): Promise<boolean>;
  getCredential(userId: string): Promise<MfaCredentialRecord | null>;
  deleteCredential(userId: string): Promise<void>;

  // --- recovery codes (stored as SHA-256 hashes, consumed atomically, once) ---
  /** Replaces every stored code (regeneration invalidates the previous ones). */
  putRecoveryHashes(userId: string, hashes: string[], now: number): Promise<void>;
  countUsableRecoveryHashes(userId: string): Promise<number>;
  /** Atomic one-shot consumption: resolves true at most once per hash. */
  consumeRecoveryHash(userId: string, hash: string, now: number): Promise<boolean>;

  // --- TOTP anti-replay (one accepted timestep per account, ever) ---
  /** Atomic reservation of the accepted timestep; false = replay/concurrent loss. */
  consumeTimestep(userId: string, timestep: number): Promise<boolean>;

  // --- login challenges (the ONLY path to finalize an MFA-gated login) ---
  putChallenge(record: MfaChallengeRecord): Promise<void>;
  getChallenge(challengeHash: string): Promise<MfaChallengeRecord | null>;
  /** One-shot consumption (live, unconsumed challenge); false when absent/expired/used. */
  consumeChallenge(challengeHash: string, now: number): Promise<boolean>;
  /** Records one failed verification; when the budget is exhausted the challenge is
   *  invalidated on the spot (anti brute-force: the code space cannot be ground). */
  recordChallengeFailure(challengeHash: string, maxFailures: number): Promise<void>;

  // --- step-up proofs (bound to the session token hash, expire by age) ---
  putStepUp(record: MfaStepUpRecord, now: number): Promise<void>;
  getStepUp(sessionTokenHash: string, now: number, maxAgeMs: number): Promise<MfaStepUpRecord | null>;
  deleteStepUpsForUser(userId: string): Promise<void>;
}

/** The MFA policy knobs (server-side constants by default, injectable for tests). */
export interface MfaPolicy {
  /** TOTP parameters (authenticator-compatible defaults: SHA-1/6/30). */
  digits: number;
  period: number; // seconds
  /** Clock-drift tolerance in periods (±1 = ±30 s; never widened arbitrarily). */
  window: number;
  /** A login challenge lives at most this long (ms) and is single-use. */
  challengeTtlMs: number;
  /** Max failed verifications before a challenge is invalidated. */
  challengeMaxFailures: number;
  /** A step-up proof older than this is no longer "recent" (ms). */
  stepUpTtlMs: number;
  /** Recovery codes per enrollment. */
  recoveryCodeCount: number;
}

export const DEFAULT_MFA_POLICY: MfaPolicy = {
  digits: 6,
  period: 30,
  window: 1,
  challengeTtlMs: 5 * 60_000,
  challengeMaxFailures: 5,
  stepUpTtlMs: 15 * 60_000,
  recoveryCodeCount: 10,
};

/** Who is REQUIRED to use MFA — decided by the backend (the composition binds the U3
 *  read port: holders of `authorization.manage` are privileged). Fail-closed: an absent
 *  callback means "cannot prove the account is unprivileged" → required. */
export type PrivilegedOf = (userId: string) => Promise<boolean>;

export interface MfaServiceDeps {
  repository: MfaRepository;
  /** The encryption key bytes (parsed from the deployment configuration; when absent,
   *  every MFA flow is fail-closed). */
  key: Buffer | null;
  /** Whether this account is required to use MFA (privilege-driven). */
  privilegedOf: PrivilegedOf;
  policy?: MfaPolicy;
  /** The OTP issuer/account label of the otpauth:// URI (display only, not secret). */
  issuer: string;
  now?: () => number;
}
