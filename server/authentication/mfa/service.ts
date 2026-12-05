import { TOTP, Secret } from 'otpauth';
import { randomBytes, randomInt } from 'node:crypto';
import type { User } from '@/core/user';
import { authenticateCredentials, createSessionForUser, type AuthDeps } from '../service';
import type { SessionRecord } from '@/core/authentication';
import {
  DEFAULT_MFA_POLICY,
  MfaError,
  type MfaServiceDeps,
  type MfaChallengeRecord,
} from './ports';
import { aadFor, openSecret, sealSecret, sha256Hex } from './secretBox';

/**
 * The U2 MFA SERVICE (the one and only orchestration — no MFA logic in any route):
 * enrollment (pending secret → explicit confirmation → atomic activation), login
 * finalization (single-use short-lived challenge → full session), TOTP verification
 * with ATOMIC anti-replay, single-use hashed recovery codes, and recent
 * re-authentication proofs (step-up) bound to the session token hash.
 *
 * Fail-closed everywhere: no key, no repository row, an expired/consumed challenge, a
 * replayed timestep, a non-active account — every refusal is the same generic error.
 * The TOTP engine is the audited third-party `otpauth` library; everything around it
 * (policy, persistence, anti-replay, lifecycle) is U2's own contract.
 */

const nowOf = (deps: MfaServiceDeps): number => deps.now?.() ?? Date.now();

type ClockDeps = { now?: () => number };

const newChallengeToken = (): string => randomBytes(32).toString('base64url');

/** The RECOVERY code shape: 10 base32 characters grouped 4-3-3 (CSPRNG, human-copyable). */
const newRecoveryCode = (): string => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // RFC 4648 base32 (no ambiguous 0/1)
  const chars = Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 7).join('')}-${chars.slice(7, 10).join('')}`;
};

/** A fresh cryptographically-random TOTP secret (Base32) — otpauth generates with a
 *  CSPRNG; the size matches the 160-bit RFC recommendation. */
const newSecret = (): Secret => new Secret({ size: 20 });

const totpOf = (deps: MfaServiceDeps, secretBase32: string, accountLabel: string): TOTP =>
  new TOTP({
    issuer: deps.issuer,
    label: accountLabel,
    algorithm: 'SHA1', // the authenticator-app baseline (RFC 6238 with HMAC-SHA-1)
    digits: deps.policy?.digits ?? DEFAULT_MFA_POLICY.digits,
    period: deps.policy?.period ?? DEFAULT_MFA_POLICY.period,
    secret: Secret.fromBase32(secretBase32),
  });

const requireKey = (deps: MfaServiceDeps): Buffer => {
  if (!deps.key) throw new MfaError('storage-unavailable', 'mfa-encryption-key-unconfigured');
  return deps.key;
};

// ---------------------------------------------------------------------------
// Enrollment
// ---------------------------------------------------------------------------

export interface EnrollmentStart {
  /** The otpauth:// URI (shown ONCE, never logged, never persisted in clear). */
  otpauthUri: string;
  /** The Base32 secret (shown ONCE for manual entry, never logged). */
  secretBase32: string;
}

/** Starts (or restarts) an enrollment: a fresh PENDING secret replaces any previous
 *  unconfirmed attempt — an abandoned enrollment leaves no usable credential behind. */
export async function startEnrollment(
  deps: MfaServiceDeps,
  user: User,
  now0?: number
): Promise<EnrollmentStart> {
  const key = requireKey(deps);
  const now = now0 ?? deps.now?.() ?? Date.now();
  const secret = newSecret();
  const accountLabel = user.email; // the authenticator row label (display only)
  const totp = totpOf(deps, secret.base32, accountLabel);
  await deps.repository.putEnrollment(
    user.userId,
    { secretBox: sealSecret(secret.base32, key, aadFor(user.userId, 'mfa')), createdAt: now },
    now
  );
  return { otpauthUri: totp.toString(), secretBase32: secret.base32 };
}

/** Confirms the pending enrollment with a valid code: verifies against the PENDING
 *  secret, reserves the timestep atomically (no replay window), then promotes the
 *  pending secret to the credential and issues the one-time recovery codes. */
export async function confirmEnrollment(
  deps: MfaServiceDeps,
  user: User,
  token: unknown,
  now0?: number
): Promise<{ recoveryCodes: string[] }> {
  const key = requireKey(deps);
  const now = now0 ?? deps.now?.() ?? Date.now();
  const pending = await deps.repository.getEnrollment(user.userId);
  if (!pending) throw new MfaError('invalid-input', 'no-pending-enrollment');
  const secretBase32 = openSecret(pending.secretBox, key, aadFor(user.userId, 'mfa'));
  const totp = totpOf(deps, secretBase32, user.email);
  const delta = verifyTotpToken(deps, totp, token, now);
  if (delta === null) throw new MfaError('invalid-credentials', 'totp-mismatch');
  if (!(await deps.repository.consumeTimestep(user.userId, totp.counter({ timestamp: now }) + delta))) {
    throw new MfaError('invalid-credentials', 'totp-replayed');
  }
  const activated = await deps.repository.activateEnrollment(user.userId, now);
  if (!activated) throw new MfaError('invalid-input', 'no-pending-enrollment');
  const recoveryCodes = await issueRecoveryCodes(deps, user.userId, now);
  return { recoveryCodes };
}

/** Voluntary re-enrollment (renewal): requires a USABLE credential — the caller proves
 *  the current secret first (a fresh code), the new pending secret then replaces it. */
export async function replaceEnrollment(
  deps: MfaServiceDeps,
  user: User,
  currentToken: unknown,
  now0?: number
): Promise<EnrollmentStart> {
  const key = requireKey(deps);
  const now = now0 ?? deps.now?.() ?? Date.now();
  const credential = await deps.repository.getCredential(user.userId);
  if (!credential) throw new MfaError('invalid-input', 'not-enrolled');
  const secretBase32 = openSecret(credential.secretBox, key, aadFor(user.userId, 'mfa'));
  const totp = totpOf(deps, secretBase32, user.email);
  const delta = verifyTotpToken(deps, totp, currentToken, now);
  if (delta === null) throw new MfaError('invalid-credentials', 'totp-mismatch');
  if (!(await deps.repository.consumeTimestep(user.userId, totp.counter({ timestamp: now }) + delta))) {
    throw new MfaError('invalid-credentials', 'totp-replayed');
  }
  return startEnrollment(deps, user, now);
}

// ---------------------------------------------------------------------------
// Verification (login finalization + inline checks)
// ---------------------------------------------------------------------------

/** Verifies a presented token against the CONFIRMED credential: TOTP first (with the
 *  atomic anti-replay reservation), then a single-use recovery code. A `null` delta
 *  MUST be checked explicitly (otpauth contract: 0 is a valid delta). */
export async function verifyMfaToken(deps: MfaServiceDeps, user: User, token: unknown, now0?: number): Promise<boolean> {
  const key = requireKey(deps);
  const now = now0 ?? deps.now?.() ?? Date.now();
  if (typeof token !== 'string' || token.length === 0 || token.length > 32) return false;
  const credential = await deps.repository.getCredential(user.userId);
  if (!credential) return false;
  let secretBase32: string;
  try {
    secretBase32 = openSecret(credential.secretBox, key, aadFor(user.userId, 'mfa'));
  } catch {
    return false; // fail-closed: an undecryptable box (wrong/missing key, corruption) is a refusal
  }
  const totp = totpOf(deps, secretBase32, user.email);
  const delta = verifyTotpToken(deps, totp, token, now);
  if (delta !== null) {
    // Atomic anti-replay: the accepted timestep is reserved ONCE (PK conflict = replay).
    const timestep = totp.counter({ timestamp: now }) + delta;
    return deps.repository.consumeTimestep(user.userId, timestep);
  }
  // Not a TOTP hit: try a single-use recovery code (hashed, consumed atomically).
  return deps.repository.consumeRecoveryHash(user.userId, sha256Hex(token.trim().toUpperCase()), now);
}

/** Validates the token SHAPE and time-window against the engine; the caller owns the
 *  anti-replay reservation (this function is pure with respect to storage). */
function verifyTotpToken(deps: MfaServiceDeps, totp: TOTP, token: unknown, now: number): number | null {
  if (typeof token !== 'string') return null;
  const digits = deps.policy?.digits ?? DEFAULT_MFA_POLICY.digits;
  const window = deps.policy?.window ?? DEFAULT_MFA_POLICY.window;
  const cleaned = token.replace(/\s+/g, '');
  if (!new RegExp(`^[0-9]{${digits}}$`).test(cleaned)) return null;
  const delta = totp.validate({ token: cleaned, window, timestamp: now });
  return delta === null ? null : delta;
}

// ---------------------------------------------------------------------------
// Recovery codes
// ---------------------------------------------------------------------------

/** Issues a fresh batch of one-time recovery codes (the returned PLAIN codes are shown
 *  exactly once; storage receives only SHA-256 hashes; regeneration invalidates all
 *  previous codes). */
export async function issueRecoveryCodes(deps: MfaServiceDeps, userId: string, now0?: number): Promise<string[]> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const count = deps.policy?.recoveryCodeCount ?? DEFAULT_MFA_POLICY.recoveryCodeCount;
  const codes = Array.from({ length: count }, () => newRecoveryCode());
  await deps.repository.putRecoveryHashes(
    userId,
    codes.map((code) => sha256Hex(code)),
    now
  );
  return codes;
}

export async function regenerateRecoveryCodes(deps: MfaServiceDeps, user: User, _now0?: number): Promise<string[]> {
  const credential = await deps.repository.getCredential(user.userId);
  if (!credential) throw new MfaError('invalid-input', 'not-enrolled');
  return issueRecoveryCodes(deps, user.userId, nowOf(deps));
}

// ---------------------------------------------------------------------------
// Login challenges (MFA-pending state — NEVER a business session)
// ---------------------------------------------------------------------------

export interface LoginChallenge {
  /** Opaque single-use token, TTL-bounded, limited to the MFA endpoints. */
  challenge: string;
  /** Whether the account still has to CONFIRM an enrollment before verifying. */
  purpose: 'verify' | 'enroll';
}

/** Creates the finalization challenge of an MFA-gated login (the password already
 *  matched — the challenge is what the password alone can NEVER buy). */
export async function createLoginChallenge(deps: MfaServiceDeps, user: User, now0?: number): Promise<LoginChallenge> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const ttl = deps.policy?.challengeTtlMs ?? DEFAULT_MFA_POLICY.challengeTtlMs;
  const enrolled = (await deps.repository.getCredential(user.userId)) !== null;
  const purpose: MfaChallengeRecord['purpose'] = enrolled ? 'verify' : 'enroll';
  const challenge = newChallengeToken();
  await deps.repository.putChallenge({
    challengeHash: sha256Hex(challenge),
    userId: user.userId,
    purpose,
    expiresAt: now + ttl,
    failures: 0,
  });
  return { challenge, purpose };
}

/** Records one failed verification against the challenge (budget → invalidated). */
export async function recordChallengeFailure(deps: MfaServiceDeps, challenge: string, _now0?: number): Promise<void> {
  const maxFailures = deps.policy?.challengeMaxFailures ?? DEFAULT_MFA_POLICY.challengeMaxFailures;
  await deps.repository.recordChallengeFailure(sha256Hex(challenge), maxFailures);
}

/** The BOUNDED-retry finalization of a login challenge (audit R-3): the verification
 *  runs FIRST and the challenge is consumed ONLY on success — an occasional wrong code
 *  no longer costs the whole login. Every refusal still counts against the challenge's
 *  ATOMIC failure budget (invalidated on exhaustion, so the brute-force protection is
 *  never weaker than before), the expiry is re-checked server-side at every attempt,
 *  and a SUCCESS consumes the challenge with the guarded single-use update — a
 *  concurrent finalization loses that UPDATE and can never buy a second session. The
 *  anti-replay stays the verifier's responsibility (`consumeTimestep`). A `verify`
 *  throwing `invalid-credentials` counts as a failure and is re-thrown unchanged; any
 *  other error propagates WITHOUT counting (a storage failure is never a wrong code). */
export async function finalizeChallenge(
  deps: MfaServiceDeps,
  challenge: unknown,
  expectedPurpose: MfaChallengeRecord['purpose'],
  verify: (userId: string) => Promise<boolean>,
  now0?: number
): Promise<{ userId: string }> {
  if (typeof challenge !== 'string' || challenge.length === 0 || challenge.length > 512) {
    throw new MfaError('invalid-credentials', 'challenge-shape');
  }
  const now = now0 ?? deps.now?.() ?? Date.now();
  const maxFailures = deps.policy?.challengeMaxFailures ?? DEFAULT_MFA_POLICY.challengeMaxFailures;
  const record = await deps.repository.getChallenge(sha256Hex(challenge));
  if (!record || record.purpose !== expectedPurpose || record.expiresAt <= now) {
    throw new MfaError('invalid-credentials', 'challenge-invalid');
  }
  if (record.failures >= maxFailures) {
    throw new MfaError('invalid-credentials', 'challenge-exhausted');
  }
  let ok: boolean;
  try {
    ok = await verify(record.userId);
  } catch (error) {
    if ((error as MfaError)?.code === 'invalid-credentials') {
      await recordChallengeFailure(deps, challenge, maxFailures);
    }
    throw error; // the original error (counted or fail-closed) is always the answer
  }
  if (!ok) {
    await recordChallengeFailure(deps, challenge, maxFailures);
    throw new MfaError('invalid-credentials', 'totp-mismatch');
  }
  const consumed = await deps.repository.consumeChallenge(record.challengeHash, now);
  if (!consumed) throw new MfaError('invalid-credentials', 'challenge-used'); // the concurrent finalization loses
  return { userId: record.userId };
}

// ---------------------------------------------------------------------------
// The ONE login orchestration (U2) — used by BOTH the user routes and the
// backoffice login (no MFA logic in any route handler).
// ---------------------------------------------------------------------------

export type MfaGatedLogin =
  | { kind: 'session'; user: User; token: string; session: SessionRecord }
  | {
      kind: 'mfa-required';
      challenge: string;
      purpose: 'verify' | 'enroll';
      /** For an `enroll` purpose: the once-shown otpauth URI and secret (the pending
       *  enrollment is CREATED here — the password match is its only gate). */
      otpauthUri?: string;
      secretBase32?: string;
    }
  | { kind: 'refused' }; // a privileged account WITHOUT an enrollment: fail-closed

/** The U2 login under the MFA policy: credentials first (lockout/generic failure),
 *  then — for a PRIVILEGED account only — a single-use short-lived challenge INSTEAD
 *  of the session. A plain account keeps the historical one-step login. */
export async function loginWithMfa(
  auth: Pick<AuthDeps, 'users' | 'authentication' | 'settings' | 'sessions'> & ClockDeps,
  mfa: MfaServiceDeps | null,
  input: { username: string; password: string; rememberMe?: boolean },
  now0?: number
): Promise<MfaGatedLogin> {
  const { user } = await authenticateCredentials(auth, input, now0);
  if (!mfa) return { kind: 'refused' }; // no MFA runtime: a privileged login CANNOT be proven safe → fail-closed
  const required = await mfa.privilegedOf(user.userId).catch(() => true);
  if (!required) {
    // A voluntary enrollment (any account) makes the second factor mandatory at login.
    const enrolled = (await mfa.repository.getCredential(user.userId)) !== null;
    if (!enrolled) {
      const { token, session } = await createSessionForUser(auth, user, input.rememberMe === true, now0);
      // The initial authentication IS a recent re-authentication of this session.
      await recordStepUp(mfa, user.userId, sha256Hex(token), now0);
      return { kind: 'session', user, token, session };
    }
  }
  const challenge = await createLoginChallenge(mfa, user, now0);
  if (challenge.purpose === 'enroll') {
    // First login of a privileged account: the challenge CREATES the pending
    // enrollment and carries the once-shown otpauth URI (the password match gates it).
    const started = await startEnrollment(mfa, user, now0);
    return {
      kind: 'mfa-required',
      challenge: challenge.challenge,
      purpose: 'enroll',
      otpauthUri: started.otpauthUri,
      secretBase32: started.secretBase32,
    };
  }
  return { kind: 'mfa-required', challenge: challenge.challenge, purpose: 'verify' };
}

/** Creates the FULL session after a challenge verification succeeded (the MFA proof
 *  is recorded as the session's initial recent re-authentication). */
export async function createSessionAfterMfa(
  auth: Pick<AuthDeps, 'users' | 'settings' | 'sessions'> & ClockDeps,
  mfa: MfaServiceDeps,
  user: User,
  rememberMe: boolean,
  now0?: number
): Promise<{ token: string; session: SessionRecord }> {
  const { token, session } = await createSessionForUser(auth, user, rememberMe, now0);
  await recordStepUp(mfa, user.userId, sha256Hex(token), now0);
  return { token, session };
}

// ---------------------------------------------------------------------------
// Step-up (recent re-authentication bound to the session)
// ---------------------------------------------------------------------------

/** Records a fresh proof, BOUND to the session token hash (a stolen user id alone
 *  proves nothing; a proof never survives the session it belongs to). */export async function recordStepUp(deps: MfaServiceDeps, userId: string, sessionTokenHash: string, _now0?: number): Promise<void> {
  const now = nowOf(deps); // ONE clock read: the stored timestamp IS the validated one
  await deps.repository.putStepUp({ sessionTokenHash, userId, verifiedAt: now }, now);
}

/** Invalidates every re-authentication proof of the account (a sensitive credential
 *  transition re-earns proofs one session at a time). */
export async function deleteStepUpsForUser(deps: MfaServiceDeps, userId: string): Promise<void> {
  await deps.repository.deleteStepUpsForUser(userId);
}

/** Is the re-authentication of THIS session recent enough for sensitive operations? */
export async function hasRecentStepUp(
  deps: MfaServiceDeps,
  sessionTokenHash: string,
  now0?: number
): Promise<boolean> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const ttl = deps.policy?.stepUpTtlMs ?? DEFAULT_MFA_POLICY.stepUpTtlMs;
  const proof = await deps.repository.getStepUp(sessionTokenHash, now, ttl);
  return proof !== null;
}

/** Are all MFA obligations of this account currently satisfied? A privileged account
 *  MUST be enrolled (fail-closed: an unprovable state is a refusal). */
export async function mfaObligationsSatisfied(deps: MfaServiceDeps, user: User): Promise<boolean> {
  const privileged = await deps.privilegedOf(user.userId).catch(() => true);
  if (!privileged) return true;
  return (await deps.repository.getCredential(user.userId)) !== null;
}

// ---------------------------------------------------------------------------
// Status / disable
// ---------------------------------------------------------------------------

export async function mfaStatus(
  deps: MfaServiceDeps,
  user: User
): Promise<{ enrolled: boolean; required: boolean; usableRecoveryCodes: number }> {
  const [credential, required, usableRecoveryCodes] = await Promise.all([
    deps.repository.getCredential(user.userId),
    deps.privilegedOf(user.userId).catch(() => true),
    deps.repository.countUsableRecoveryHashes(user.userId),
  ]);
  return { enrolled: credential !== null, required, usableRecoveryCodes };
}

/** Disables MFA. A PRIVILEGED account NEVER loses its second factor through this flow
 *  (recovery of a privileged account is a secured, audited procedure — never a plain
 *  self-service disable). */
export async function disableMfa(deps: MfaServiceDeps, user: User, now0?: number): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const privileged = await deps.privilegedOf(user.userId).catch(() => true);
  if (privileged) throw new MfaError('forbidden', 'privileged-mfa-is-policy');
  await deps.repository.deleteCredential(user.userId);
  await deps.repository.putRecoveryHashes(user.userId, [], now);
  await deps.repository.deleteStepUpsForUser(user.userId);
}
