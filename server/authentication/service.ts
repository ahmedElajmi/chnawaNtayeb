/**
 * The Authentication services (GO U2, validated cadrage). Every flow below is one of the
 * validated guarantees; the tests name each of them. No HTTP here (U5 wires the routes),
 * no RBAC (U3), no lifecycle workflow (U4 — but the socle states they build on live in
 * `@/core/user`), no SMTP transport (the MailSender port is injected).
 *
 * Anti-enumeration rule: an unknown username, a wrong password and an unverified account
 * answer the SAME generic failure (`invalid-credentials`) — the account existence is
 * never revealed through authentication. The lock state stays observable (`locked`): the
 * attacker sees it anyway through the lockout itself.
 */

import type { AuthenticationRecord, SessionRecord } from '@/core/authentication';
import { sessionInvalidReason, computeSessionWindow, refreshedExpiry } from '@/core/authentication';
import type { User, UserCreation } from '@/core/user';
import { normalizeUsername, normalizeEmail, isValidUsername, isValidUserEmail, sameUsername } from '@/core/user';
import type { UserRepository } from '../user/userRepository';
import { UserRepositoryError } from '../user/userRepository';
import {
  AuthenticationError,
  type AuthenticationRepository,
  type MailSender,
  type RegistrationStore,
  type SecuritySettingsRepository,
  type SecurityTokenRepository,
  type SessionRepository,
} from './ports';
import {
  dummyVerification,
  generateOpaqueToken,
  hashPassword,
  passwordMeetsPolicy,
  passwordNeedsUpgrade,
  sha256Hex,
  verifyPasswordHash,
} from './security';
import { UNLOCK_ACCOUNT_PERMISSION } from '@/core/authorization';

export interface AuthDeps {
  users: UserRepository;
  authentication: AuthenticationRepository;
  sessions: SessionRepository;
  tokens: SecurityTokenRepository;
  settings: SecuritySettingsRepository;
  registration: RegistrationStore;
  mail: MailSender;
  /** U3 — the OPTIONAL authorization callback (fail-closed): when absent, every
   *  administration flow refuses. The composition injects
   *  `(userId, permissionId) => port.can(...)` — no cache, one coherent read. */
  authorize?: (actorUserId: string, permissionId: string) => Promise<boolean>;
  now?: () => number;
}

const GENERIC_FAILURE = (): AuthenticationError => new AuthenticationError('invalid-credentials');

const isLiveSession = (session: SessionRecord | null, now: number): session is SessionRecord =>
  !!session && sessionInvalidReason(session, now) === null;

/** Every flow accepts only the ports it uses, plus the optional injected clock. */
interface ClockDeps {
  now?: () => number;
}

/** Registration: a pending-verification User + its credentials, ONE atomic composition.
 *  A verification token is mailed to the address (Fake in U2). */
export async function register(
  deps: Pick<AuthDeps, 'settings' | 'registration' | 'tokens' | 'mail'> & ClockDeps,
  input: Omit<UserCreation, 'status' | 'userId'> & { password: string },
  now0?: number
): Promise<{ user: User; verificationSentTo: string }> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  if (!passwordMeetsPolicy(input.password, settings)) {
    throw new AuthenticationError('weak-password');
  }
  const phc = await hashPassword(input.password);
  const created = await deps.registration.registerAccount({
    user: {
      userId: '',
      username: normalizeUsername(input.username),
      email: normalizeEmail(input.email),
      firstName: input.firstName,
      lastName: input.lastName,
      ...(input.phone ? { phone: input.phone } : {}),
      preferredLanguage: input.preferredLanguage,
      status: 'pending_verification',
    },
    passwordPhc: phc,
    now,
  });
  const token = generateOpaqueToken();
  const record = await deps.tokens.createEmailToken({
    tokenHash: sha256Hex(token),
    userId: created.userId,
    purpose: 'verify',
    now,
    settings,
  });
  await deps.mail.send({
    to: created.email,
    subject: 'Verify your e-mail',
    body: `verification token: ${token} (expires ${record.expiresAt})`,
  });
  return { user: created, verificationSentTo: created.email };
}

/** Login by USERNAME ONLY (A-2). Unknown account, wrong password, unverified/disabled/
 *  deleted account: the same generic failure. The session is opaque — only the hash is
 *  stored; the caller receives the token once. */
/** Authenticates username+password (lockout, generic failure, account state) WITHOUT
 *  creating any session. The session creation is a SEPARATE step so the MFA policy can
 *  interpose its challenge between the credential match and the session (Lot MFA). */
export async function authenticateCredentials(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'settings'> & ClockDeps,
  input: { username: string; password: string },
  now0?: number
): Promise<{ user: User }> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const username = normalizeUsername(input.username);
  const user = isValidUsername(username) ? await deps.users.findByUsername(username) : null;
  const auth: AuthenticationRecord | null = user ? await deps.authentication.get(user.userId) : null;
  if (!user || !auth) {
    await dummyVerification(); // same cost, no oracle
    throw GENERIC_FAILURE();
  }
  if (auth.lockedUntil !== undefined && auth.lockedUntil !== null && Date.parse(auth.lockedUntil) > now) {
    throw new AuthenticationError('locked');
  }
  if (!settings.lockoutAutoUnlock && auth.failedAttempts >= settings.lockoutMaxAttempts) {
    throw new AuthenticationError('locked'); // manual unlock only (administration)
  }
  const ok = await verifyPasswordHash(auth.passwordPhc, input.password);
  if (!ok) {
    const recorded = await deps.authentication.recordFailure(user.userId, settings, now);
    // The lock state IS observable (the attacker sees it through the lockout itself) —
    // distinct from the generic credential failure.
    const lockedNow =
      (recorded.lockedUntil !== undefined && Date.parse(recorded.lockedUntil) > now) ||
      (!settings.lockoutAutoUnlock && recorded.failedAttempts >= settings.lockoutMaxAttempts);
    throw new AuthenticationError(lockedNow ? 'locked' : 'invalid-credentials');
  }
  // The password matched: a non-active state is still a generic refusal (no oracle).
  if (user.status !== 'active') throw GENERIC_FAILURE();
  await deps.authentication.recordSuccess(user.userId, now);
  if (passwordNeedsUpgrade(auth.passwordPhc)) {
    await deps.authentication.updatePassword(user.userId, await hashPassword(input.password), now);
  }
  return { user };
}

/** Creates the (full) U2 session of an authenticated account. */
export async function createSessionForUser(
  deps: Pick<AuthDeps, 'users' | 'settings' | 'sessions'> & ClockDeps,
  user: User,
  rememberMe: boolean,
  now0?: number
): Promise<{ token: string; session: SessionRecord }> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const token = generateOpaqueToken();
  const session = await deps.sessions.create({
    tokenHash: sha256Hex(token),
    userId: user.userId,
    rememberMe,
    now,
    settings,
  });
  return { token, session };
}

export async function login(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'settings' | 'sessions'> & ClockDeps,
  input: { username: string; password: string; rememberMe?: boolean },
  now0?: number
): Promise<{ user: User; token: string; session: SessionRecord }> {
  const { user } = await authenticateCredentials(deps, input, now0);
  const { token, session } = await createSessionForUser(deps, user, input.rememberMe === true, now0);
  return { user, token, session };
}

/** The session behind a presented token, renewed (amortized) when live. The invalidity
 *  reason never leaves this module — `session-invalid` for every case. */
export async function requireSession(
  deps: Pick<AuthDeps, 'users' | 'sessions' | 'settings'> & ClockDeps,
  token: unknown,
  now0?: number
): Promise<{ user: User; session: SessionRecord }> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  if (typeof token !== 'string' || token.length === 0 || token.length > 512) {
    throw new AuthenticationError('session-invalid');
  }
  const hash = sha256Hex(token);
  const session = await deps.sessions.findByHash(hash);
  if (!isLiveSession(session, now)) throw new AuthenticationError('session-invalid');
  const touched = await deps.sessions.touch(hash, now, settings);
  const user = await deps.users.get((touched ?? session).userId);
  if (!user || user.status !== 'active') {
    // A disabled/deleted account cannot keep an authenticated access (cadrage).
    await deps.sessions.revoke(hash, now);
    throw new AuthenticationError('session-invalid');
  }
  return { user, session: touched ?? session };
}

export async function logout(
  deps: Pick<AuthDeps, 'sessions' | 'settings'> & ClockDeps,
  token: unknown,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  if (typeof token !== 'string' || token.length === 0) throw new AuthenticationError('session-invalid');
  await deps.sessions.revoke(sha256Hex(token), now);
}

export async function logoutAll(
  deps: Pick<AuthDeps, 'users' | 'sessions' | 'settings'> & ClockDeps,
  token: unknown,
  now0?: number
): Promise<number> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const { session } = await requireSession(deps, token, now);
  return deps.sessions.revokeAllForUser(session.userId, session.tokenHash, now);
}

/** E-mail verification (A-7: no authenticated session before it). The token is consumed
 *  atomically (usage unique); the socle transition decides. */
export async function verifyEmail(
  deps: Pick<AuthDeps, 'users' | 'tokens'> & ClockDeps,
  token: unknown,
  now0?: number
): Promise<User> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const record = await consumeToken(deps, token, 'verify', now);
  const user = await deps.users.get(record.userId);
  if (!user) throw new AuthenticationError('unknown-user');
  if (user.status !== 'pending_verification') {
    // Already verified (a re-clicked link): idempotent success, no state change.
    return user;
  }
  const activated = await deps.users.setStatus(record.userId, 'active', now);
  if (!activated) throw new AuthenticationError('unknown-user');
  return activated;
}

async function consumeToken(
  deps: Pick<AuthDeps, 'tokens' | 'users'> & ClockDeps,
  token: unknown,
  purpose: 'verify' | 'change',
  now: number
) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 512) {
    throw new AuthenticationError('token-invalid');
  }
  const record = await deps.tokens.consumeEmailToken(sha256Hex(token), now);
  if (!record || record.purpose !== purpose) throw new AuthenticationError('token-invalid');
  return record;
}

/** Renvoi (no oracle: the answer is the same whether the account exists, is verified or
 *  was never registered). Accepts the username or the e-mail. */
export async function resendVerification(
  deps: Pick<AuthDeps, 'users' | 'tokens' | 'settings' | 'mail'> & ClockDeps,
  identifier: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const byUsername = await deps.users.findByUsername(identifier);
  const user = byUsername ?? (await deps.users.findByEmail(normalizeEmail(identifier)));
  if (!user || user.status !== 'pending_verification') return; // silent no-op, same answer
  const token = generateOpaqueToken();
  const record = await deps.tokens.createEmailToken({
    tokenHash: sha256Hex(token),
    userId: user.userId,
    purpose: 'verify',
    now,
    settings,
  });
  await deps.mail.send({
    to: user.email,
    subject: 'Verify your e-mail',
    body: `verification token: ${token} (expires ${record.expiresAt})`,
  });
}

/** Password reset demand (anti-enumeration: the SAME success answer whatever the
 *  outcome). Sent to the VERIFIED address of the account only. */
export async function requestPasswordReset(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'tokens' | 'settings' | 'mail'> & ClockDeps,
  identifier: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const byUsername = await deps.users.findByUsername(identifier);
  const user = byUsername ?? (await deps.users.findByEmail(normalizeEmail(identifier)));
  if (!user || user.status === 'pending_verification' || !user.email) return;
  const auth = await deps.authentication.get(user.userId);
  if (!auth) return;
  const token = generateOpaqueToken();
  const record = await deps.tokens.replacePendingPasswordToken({
    tokenHash: sha256Hex(token),
    userId: user.userId,
    now,
    settings,
  });
  await deps.mail.send({
    to: user.email,
    subject: 'Reset your password',
    body: `reset token: ${token} (expires ${record.expiresAt})`,
  });
}

/** Reset with a secure token: the old password is NOT required (cadrage). Revokes ALL the
 *  sessions of the account and notifies. */
export async function resetPassword(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'tokens' | 'sessions' | 'settings' | 'mail'> & ClockDeps,
  token: unknown,
  newPassword: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  if (typeof token !== 'string' || token.length === 0 || token.length > 512) {
    throw new AuthenticationError('token-invalid');
  }
  const record = await deps.tokens.consumePasswordToken(sha256Hex(token), now);
  if (!record) throw new AuthenticationError('token-invalid');
  if (!passwordMeetsPolicy(newPassword, settings)) throw new AuthenticationError('weak-password');
  const user = await deps.users.get(record.userId);
  if (!user) throw new AuthenticationError('unknown-user');
  await deps.authentication.updatePassword(record.userId, await hashPassword(newPassword), now);
  await deps.authentication.recordSuccess(record.userId, now); // attempts reset with the new password
  await deps.sessions.revokeAllForUser(record.userId, null, now); // every session dies
  await deps.mail.send({
    to: user.email,
    subject: 'Your password was changed',
    body: 'Your password was reset. If this was not you, contact the support.',
  });
}

/** Sensitive change: the CURRENT password is required. Revokes the other sessions (the
 *  current one explicitly preserved when still valid). */
export async function changePassword(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'sessions' | 'settings' | 'mail'> & ClockDeps,
  token: unknown,
  currentPassword: string,
  newPassword: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const { user, session } = await requireSession(deps, token, now);
  const auth = await deps.authentication.get(user.userId);
  if (!auth) throw GENERIC_FAILURE();
  if (!(await verifyPasswordHash(auth.passwordPhc, currentPassword))) throw GENERIC_FAILURE();
  if (!passwordMeetsPolicy(newPassword, settings)) throw new AuthenticationError('weak-password');
  await deps.authentication.updatePassword(user.userId, await hashPassword(newPassword), now);
  await deps.sessions.revokeAllForUser(user.userId, session.tokenHash, now);
  await deps.mail.send({
    to: user.email,
    subject: 'Your password was changed',
    body: 'Your password was changed. All the other sessions were signed out.',
  });
}

/** Username change (sensitive: current password required; uniqueness native). No session
 *  revocation (the cadrage lists password and e-mail only); e-mail notification. */
export async function changeUsername(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'sessions' | 'settings' | 'mail'> & ClockDeps,
  token: unknown,
  currentPassword: string,
  newUsername: string,
  now0?: number
): Promise<User> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const { user } = await requireSession(deps, token, now);
  const auth = await deps.authentication.get(user.userId);
  if (!auth) throw GENERIC_FAILURE();
  if (!(await verifyPasswordHash(auth.passwordPhc, currentPassword))) throw GENERIC_FAILURE();
  const normalized = normalizeUsername(newUsername);
  if (!isValidUsername(normalized)) throw new AuthenticationError('invalid-input', 'username');
  if (sameUsername(normalized, user.username)) throw new AuthenticationError('same-username');
  try {
    const updated = await deps.users.setUsername(user.userId, normalized, now);
    if (!updated) throw new AuthenticationError('unknown-user');
    await deps.mail.send({
      to: user.email,
      subject: 'Your username was changed',
      body: `Your username is now ${normalized}.`,
    });
    return updated;
  } catch (error) {
    if (error instanceof UserRepositoryError && error.code === 'username-taken') {
      throw new AuthenticationError('username-taken');
    }
    throw error;
  }
}

/** E-mail change demand: current password required; the candidate address is validated
 *  (shape + pre-check) and travels ONLY inside the token; the current address stays in
 *  `users` until the transactional confirmation. One pending demand at a time (the new
 *  demand atomically revokes the previous ones). */
export async function requestEmailChange(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'tokens' | 'sessions' | 'settings' | 'mail'> & ClockDeps,
  token: unknown,
  currentPassword: string,
  newEmail: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  const { user } = await requireSession(deps, token, now);
  const auth = await deps.authentication.get(user.userId);
  if (!auth) throw GENERIC_FAILURE();
  if (!(await verifyPasswordHash(auth.passwordPhc, currentPassword))) throw GENERIC_FAILURE();
  const candidate = normalizeEmail(newEmail);
  if (!isValidUserEmail(candidate)) throw new AuthenticationError('invalid-input', 'email');
  if (candidate === user.email) throw new AuthenticationError('same-email');
  const holder = await deps.users.findByEmail(candidate);
  if (holder && holder.userId !== user.userId) throw new AuthenticationError('email-taken');
  const token0 = generateOpaqueToken();
  const record = await deps.tokens.createEmailToken({
    tokenHash: sha256Hex(token0),
    userId: user.userId,
    purpose: 'change',
    newEmail: candidate,
    now,
    settings,
  });
  await deps.mail.send({
    to: candidate,
    subject: 'Confirm your new e-mail',
    body: `confirmation token: ${token0} (expires ${record.expiresAt})`,
  });
}

/** Confirmation (via the link, out-of-band): the token is consumed atomically, then the
 *  swap revalidates the uniqueness TRANSACTIONALLY (the native constraint decides at
 *  confirmation time); the old address stays until the success; the other sessions are
 *  revoked; the OLD address is notified. */
export async function confirmEmailChange(
  deps: Pick<AuthDeps, 'users' | 'tokens' | 'sessions' | 'settings' | 'mail'> & ClockDeps,
  token: unknown,
  now0?: number
): Promise<User> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const record = await consumeToken(deps, token, 'change', now);
  if (!record.newEmail) throw new AuthenticationError('token-invalid');
  const user = await deps.users.get(record.userId);
  if (!user) throw new AuthenticationError('unknown-user');
  const oldEmail = user.email;
  let updated: User | null = null;
  try {
    updated = await deps.users.setEmail(record.userId, record.newEmail, now);
  } catch (error) {
    if (error instanceof UserRepositoryError && error.code === 'email-taken') {
      throw new AuthenticationError('email-taken'); // lost a race with another account
    }
    throw error;
  }
  if (!updated) throw new AuthenticationError('unknown-user');
  // The confirmation happens out-of-band (no session context): every session dies and the
  // account re-authenticates (cadrage: revocation after an e-mail change).
  await deps.sessions.revokeAllForUser(record.userId, null, now);
  await deps.mail.send({
    to: oldEmail,
    subject: 'Your e-mail was changed',
    body: `The e-mail of your account is now ${record.newEmail}. All the sessions were signed out.`,
  });
  return updated;
}

/** Administrative bootstrap of the FIRST administrator user (A-9): active, pre-verified
 *  (created out-of-band by the operator), ZERO privilege (the attachment is U3).
 *  Idempotent-resistant: an existing username is refused, never overwritten; the
 *  transactional uniqueness protects concurrent runs (exactly one wins). */
export async function bootstrapAdmin(
  deps: Pick<AuthDeps, 'settings' | 'registration'> & ClockDeps,
  input: {
    username: string;
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    preferredLanguage?: string;
  /** U3 — the PRIVILEGED opt-in (bootstrap-cli only): creates the system role
   *  (found by property) and attaches it to the fresh account, inside the same
   *  transaction. Refused globally (`super-admin-exists`) when any active effective
   *  administrator already exists — the account is not created. */
  superAdmin?: { systemRoleName?: string };
  },
  now0?: number
): Promise<User> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  const settings = await deps.settings.get();
  if (!passwordMeetsPolicy(input.password, settings)) throw new AuthenticationError('weak-password');
  const phc = await hashPassword(input.password);
  try {
    return await deps.registration.registerAccount({
      user: {
        userId: '',
        username: normalizeUsername(input.username),
        email: normalizeEmail(input.email),
        firstName: input.firstName,
        lastName: input.lastName,
        preferredLanguage: input.preferredLanguage ?? 'fr',
        status: 'active',
      },
      passwordPhc: phc,
      now,
      ...(input.superAdmin
        ? {
            superAdmin: {
              systemRoleName:
                typeof input.superAdmin.systemRoleName === 'string' && input.superAdmin.systemRoleName.trim().length > 0
                  ? input.superAdmin.systemRoleName.trim().slice(0, 64)
                  : 'super-admin',
            },
          }
        : {}),
    });
  } catch (error) {
    if (error instanceof UserRepositoryError && error.code === 'username-taken') {
      throw new AuthenticationError('username-taken');
    }
    if (error instanceof UserRepositoryError && error.code === 'email-taken') {
      throw new AuthenticationError('email-taken');
    }
    throw error;
  }
}

/** The administrative account unlock (U3, additive to U2): FAIL-CLOSED — without the
 *  `authorize` callback, or when it denies `authentication.accounts.unlock`, the flow
 *  refuses with `forbidden` before touching anything. Clears the lockout state and the
 *  failure counter; never touches the password or the sessions. */
export async function unlockAccount(
  deps: Pick<AuthDeps, 'users' | 'authentication' | 'authorize'> & ClockDeps,
  actorUserId: string,
  targetUserId: string,
  now0?: number
): Promise<void> {
  const now = now0 ?? deps.now?.() ?? Date.now();
  if (typeof actorUserId !== 'string' || actorUserId.length === 0) {
    throw new AuthenticationError('forbidden', 'missing actor');
  }
  const authorized = deps.authorize ? await deps.authorize(actorUserId, UNLOCK_ACCOUNT_PERMISSION) : false;
  if (!authorized) throw new AuthenticationError('forbidden');
  const user = await deps.users.get(targetUserId);
  if (!user) throw new AuthenticationError('unknown-user');
  await deps.authentication.unlockCredentials(targetUserId, now);
}

/** Amortized renewal helper exported for the adapters/tests (the sliding rule). */
export { computeSessionWindow, refreshedExpiry };
