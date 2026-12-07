import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  isValidUserEmail,
  isValidUsername,
  normalizeEmail,
  normalizeName,
  normalizePreferredLanguage,
  normalizeUserPhone,
  normalizeUsername,
} from '@/core/user';
import type { User } from '@/core/user';
import type {
  AuthenticationError,
  MailSender,
  RegistrationStore,
  SecuritySettingsRepository,
  SecurityTokenRepository,
  SessionRepository,
} from './ports';
import type { AuthenticationRepository } from './ports';
import type { UserRepository } from '../user/userRepository';
import {
  authenticateCredentials,
  changePassword,
  createSessionForUser,
  logout,
  logoutAll,
  register,
  requestPasswordReset,
  requireSession,
  resendVerification,
  resetPassword,
  verifyEmail,
} from './service';
import { deleteStepUpsForUser, hasRecentStepUp, loginWithMfa, recordStepUp } from './mfa/service';

/** The historical one-step login when NO MFA runtime is mounted: plain accounts log in
 *  exactly as before; when the privilege oracle (U3) is available, a PRIVILEGED account
 *  is REFUSED — without a second factor its login could never be proven safe
 *  (fail-closed, never a bypass). The MFA surface stays 503 and the backoffice gate
 *  (which requires the MFA runtime) refuses everything. */
async function loginWithoutMfa(
  deps: {
    privilegedOf?: (userId: string) => Promise<boolean>;
  } & Pick<import('./service').AuthDeps, 'users' | 'authentication' | 'settings' | 'sessions'> & { now?: () => number },
  input: { username: string; password: string; rememberMe: boolean }
): Promise<
  | { kind: 'refused' }
  | { kind: 'session'; user: User; token: string; session: import('@/core/authentication').SessionRecord }
> {
  const { user } = await authenticateCredentials(deps, { username: input.username, password: input.password });
  if (deps.privilegedOf && (await deps.privilegedOf(user.userId).catch(() => true))) return { kind: 'refused' }; // unprovable = refused (fail-closed)
  const { token, session } = await createSessionForUser(deps, user, input.rememberMe);
  return { kind: 'session', user, token, session };
}

/**
 * The HTTP exposure of the U2 authentication services (U4 Lot 1). The handlers carry NO
 * business rules: they validate the shape of the input, apply the HTTP protections
 * (rate limits), call the U2 service and translate the result into the validated API
 * contract (`/api/v1` envelope: success `{ data, meta }`, error
 * `{ error: { code, message, details } }` with STABLE error codes).
 *
 * Session validation is the U2 `requireSession` — the ONLY implementation (existence,
 * revocation, idle + absolute windows, account status, revocation of sessions of
 * disabled accounts). The legacy HMAC is never involved, no fallback, ever.
 *
 * CSRF: the transport is the `Authorization: Bearer` header — credentials are NEVER
 * sent implicitly (no authentication cookie), so a cross-site request cannot carry a
 * session: the CSRF class is eliminated by construction. No state change happens on
 * GET. This analysis is recorded in the socle-authentification evolution doc.
 *
 * Audit: sensitive events are journaled through the injectable `SecurityAudit` port
 * (UTC timestamp, correlation id, event type) — never a password, a raw token, a
 * secret or a session hash.
 */

/** The injectable security journal (console JSON lines in Lot 1; a durable sink later). */
export interface SecurityAudit {
  record(event: { event: string; correlationId: string; userId?: string; detail?: string }): void;
}

/** Structured JSON line, UTC timestamp, correlation id — never any secret. */
export function createConsoleSecurityAudit(): SecurityAudit {
  return {
    record(event) {
      console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));
    },
  };
}

export interface AuthHttpDeps {
  users: UserRepository;
  authentication: AuthenticationRepository;
  sessions: SessionRepository;
  tokens: SecurityTokenRepository;
  settings: SecuritySettingsRepository;
  registration: RegistrationStore;
  mail: MailSender;
  audit?: SecurityAudit;
  /** The U2 MFA runtime (Lot MFA). When absent, the MFA surface is fail-closed: a
   *  PRIVILEGED login is refused (no proof of safety), plain accounts log in as
   *  before, and the MFA endpoints answer 503. */
  mfa?: import('./mfa/ports').MfaServiceDeps;
  /** The privilege oracle (U3), usable WITHOUT the MFA runtime: when `mfa` is absent
   *  but this is set, a plain account keeps the historical login while a PRIVILEGED
   *  account is refused (its login could never be proven safe — fail-closed). */
  privilegedOf?: (userId: string) => Promise<boolean>;
  /** The MFA secret repository (same world as the other U2 ports). */
  mfaRepository?: import('./mfa/ports').MfaRepository;
  now?: () => number;
}

/** Stable API error codes — the envelope never leaks internals. */
type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'SESSION_INVALID'
  | 'TOKEN_INVALID'
  | 'WEAK_PASSWORD'
  | 'USERNAME_TAKEN'
  | 'EMAIL_TAKEN'
  | 'SAME_EMAIL'
  | 'SAME_USERNAME'
  | 'LOCKED'
  | 'FORBIDDEN'
  | 'UNKNOWN_USER'
  | 'STORAGE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'STEP_UP_REQUIRED'
  | 'ALREADY_ENROLLED'
  | 'INTERNAL_ERROR';

const ok = (res: express.Response, data: unknown, status = 200): express.Response =>
  res.status(status).json({ data, meta: {} });

const fail = (
  res: express.Response,
  status: number,
  code: ApiErrorCode,
  message: string,
  details: unknown = null
): express.Response => res.status(status).json({ error: { code, message, details } });

/** AuthenticationError → stable API error (the storage reason stays internal). */
function translate(res: express.Response, error: unknown): express.Response {
  const authError = error as AuthenticationError;
  switch (authError?.code) {
    case 'invalid-input':
      return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    case 'weak-password':
      return fail(res, 400, 'WEAK_PASSWORD', 'The password does not meet the policy.');
    case 'username-taken':
      return fail(res, 409, 'USERNAME_TAKEN', 'This username is already taken.');
    case 'email-taken':
      return fail(res, 409, 'EMAIL_TAKEN', 'This e-mail address is already used.');
    case 'same-email':
      return fail(res, 400, 'SAME_EMAIL', 'This is already the current e-mail address.');
    case 'same-username':
      return fail(res, 400, 'SAME_USERNAME', 'This is already the current username.');
    case 'locked':
      return fail(res, 423, 'LOCKED', 'The account is temporarily locked.');
    case 'invalid-credentials':
      return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
    case 'token-invalid':
      return fail(res, 400, 'TOKEN_INVALID', 'This token is invalid or expired.');
    case 'session-invalid':
      return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    case 'unknown-user':
      return fail(res, 404, 'UNKNOWN_USER', 'Unknown account.');
    case 'forbidden':
      return fail(res, 403, 'FORBIDDEN', 'Not allowed.');
    case 'storage-unavailable':
      return fail(res, 503, 'STORAGE_UNAVAILABLE', 'The authentication storage is unavailable.');
    default:
      return fail(res, 500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  }
}

/** The public-safe account projection (no credential, no internal field). */
const publicUser = (user: User) => ({
  userId: user.userId,
  username: user.username,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  displayName: user.displayName,
  ...(user.phone ? { phone: user.phone } : {}),
  preferredLanguage: user.preferredLanguage,
  status: user.status,
});

const sessionView = (session: { expiresAt: string; absoluteExpiresAt: string }) => ({
  expiresAt: session.expiresAt,
  absoluteExpiresAt: session.absoluteExpiresAt,
});

const bearer = (req: express.Request): string | null => {
  const header = req.headers.authorization;
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
};

const bodyString = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Rate-limit overrides (deployment tuning; tests inject generous or default values). */
export interface AuthHttpLimits {
  register?: number;
  login?: number;
  verify?: number;
  resend?: number;
  resetRequest?: number;
  reset?: number;
  write?: number;
}

/**
 * Builds the router. A null deps object answers 503 STORAGE_UNAVAILABLE on every route
 * (no MySQL configured = no authentication storage — the same honesty as a null
 * DataStore; fail-closed, never a silent fallback).
 */
export function authHttpRoutes(deps: AuthHttpDeps | null, limits?: AuthHttpLimits): express.Router {
  const router = express.Router();
  const audit = deps?.audit;
  const correlationOf = (req: express.Request): string =>
    typeof req.headers['x-request-id'] === 'string'
      ? (req.headers['x-request-id'] as string).slice(0, 64)
      : crypto.randomUUID();

  const unavailable = (res: express.Response): express.Response =>
    fail(res, 503, 'STORAGE_UNAVAILABLE', 'The authentication storage is unavailable.');
  const guarded =
    (handler: (req: express.Request, res: express.Response) => Promise<express.Response>): express.RequestHandler =>
    (req, res) => {
      handler(req, res).catch(() => {
        if (!res.headersSent) fail(res, 500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
      });
    };
  if (!deps) {
    router.all('/api/v1/auth/*', (_req, res) => unavailable(res));
    return router;
  }

  const tooMany = (res: express.Response): express.Response =>
    fail(res, 429, 'RATE_LIMITED', 'Too many attempts, try later.');
  // Rate limits (memory store, single-instance): encapsulated in express-rate-limit,
  // whose store is replaceable by a shared one later (Redis is NOT a requirement). Each
  // limiter answers the validated error envelope when exhausted. The windows are the
  // deployment defaults; the LIMITS are injectable (shared-store tuning, tests).
  const lim = (windowMs: number, limit: number): express.RequestHandler =>
    rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) => tooMany(res),
    });
  const limiters = {
    register: lim(60 * 60_000, limits?.register ?? 20),
    login: lim(15 * 60_000, limits?.login ?? 10),
    verify: lim(60 * 60_000, limits?.verify ?? 20),
    resend: lim(60 * 60_000, limits?.resend ?? 5),
    resetRequest: lim(60 * 60_000, limits?.resetRequest ?? 5),
    reset: lim(60 * 60_000, limits?.reset ?? 10),
    write: lim(15 * 60_000, limits?.write ?? 30),
  };
  // Wraps the handler AFTER the limiter: the limiter calls next() when under the limit,
  // and answers 429 itself when exhausted (draft-8 headers).
  const limited = (limiter: express.RequestHandler, handler: express.RequestHandler): express.RequestHandler[] => [
    limiter,
    handler,
  ];

  // ---- Register: creates a PENDING account and mails a single-use verification token.
  router.post(
    '/api/v1/auth/register',
    ...limited(
      limiters.register,
      guarded(async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const username = normalizeUsername(bodyString(body.username));
        const email = normalizeEmail(bodyString(body.email));
        const firstName = bodyString(body.firstName).trim();
        const lastName = bodyString(body.lastName).trim();
        const preferredLanguage = bodyString(body.preferredLanguage).trim();
        const phone = bodyString(body.phone).trim();
        const fieldErrors: { field: string; message: string }[] = [];
        if (!isValidUsername(username)) fieldErrors.push({ field: 'username', message: 'invalid' });
        if (!isValidUserEmail(email)) fieldErrors.push({ field: 'email', message: 'invalid' });
        if (firstName.length === 0 || firstName.length > 64)
          fieldErrors.push({ field: 'firstName', message: 'invalid' });
        if (lastName.length === 0 || lastName.length > 64) fieldErrors.push({ field: 'lastName', message: 'invalid' });
        if (preferredLanguage.length === 0 || preferredLanguage.length > 16)
          fieldErrors.push({ field: 'preferredLanguage', message: 'invalid' });
        if (phone && phone.length > 24) fieldErrors.push({ field: 'phone', message: 'invalid' });
        if (fieldErrors.length > 0) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', fieldErrors);
        try {
          const { user, verificationSentTo } = await register(deps, {
            username,
            email,
            password: bodyString(body.password),
            firstName,
            lastName,
            ...(phone ? { phone } : {}),
            preferredLanguage,
          });
          audit?.record({ event: 'register', correlationId: correlationOf(req), userId: user.userId });
          return ok(res, { user: publicUser(user), verificationSentTo }, 201);
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Verify e-mail: consumes the single-use token atomically, activates the account.
  router.post(
    '/api/v1/auth/verify-email',
    ...limited(
      limiters.verify,
      guarded(async (req, res) => {
        const token = bodyString((req.body ?? {})['token']);
        if (!token)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'token', message: 'required' }]);
        try {
          const user = await verifyEmail(deps, token);
          audit?.record({ event: 'email-verified', correlationId: correlationOf(req), userId: user.userId });
          return ok(res, { user: publicUser(user) });
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Resend verification: the service is a silent no-op (no oracle); the answer is
  // ALWAYS the same whether the account exists, is verified or was never registered.
  router.post(
    '/api/v1/auth/resend-verification',
    ...limited(
      limiters.resend,
      guarded(async (req, res) => {
        const identifier = bodyString((req.body ?? {})['identifier']).trim();
        if (!identifier)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'identifier', message: 'required' }]);
        try {
          await resendVerification(deps, identifier);
        } catch {
          // never an oracle: the resend is a silent no-op for unknown/verified accounts
        }
        audit?.record({ event: 'resend-verification', correlationId: correlationOf(req) });
        return ok(res, {});
      })
    )
  );

  // ---- Login by USERNAME (A-2): opaque token returned ONCE, never stored in clear.
  router.post(
    '/api/v1/auth/login',
    ...limited(
      limiters.login,
      guarded(async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const username = bodyString(body.username).trim();
        const password = bodyString(body.password);
        const rememberMe = body.rememberMe === true;
        if (!username || !password)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [
            ...(!username ? [{ field: 'username', message: 'required' }] : []),
            ...(!password ? [{ field: 'password', message: 'required' }] : []),
          ]);
        try {
          // The U2 login under the MFA policy (the ONE orchestration — never in the
          // route): a privileged account receives a single-use challenge instead of a
          // session; a plain account keeps the historical one-step login. Without an
          // MFA runtime, the historical login holds for plain accounts while a
          // PRIVILEGED account is refused (no second factor can be verified —
          // fail-closed, never a bypass).
          const outcome = deps.mfa
            ? await loginWithMfa(deps, deps.mfa, { username, password, rememberMe })
            : await loginWithoutMfa(deps, { username, password, rememberMe });
          if (outcome.kind === 'mfa-required') {
            audit?.record({
              event: 'login-mfa-challenge',
              correlationId: correlationOf(req),
            });
            return ok(res, {
              mfaRequired: true,
              challenge: outcome.challenge,
              purpose: outcome.purpose,
              // ONLY for an `enroll` purpose (the once-shown otpauth URI and secret —
              // gated by the matched password; never logged, never persisted in clear).
              ...(outcome.purpose === 'enroll'
                ? { otpauthUri: outcome.otpauthUri, secretBase32: outcome.secretBase32 }
                : {}),
            });
          }
          if (outcome.kind === 'refused') {
            // No MFA runtime: a privileged login cannot be proven safe (fail-closed).
            return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
          }
          audit?.record({
            event: 'login',
            correlationId: correlationOf(req),
            userId: outcome.user.userId,
          });
          return ok(res, {
            token: outcome.token,
            user: publicUser(outcome.user),
            session: sessionView(outcome.session),
          });
        } catch (error) {
          const code = (error as AuthenticationError)?.code;
          audit?.record({
            event: code === 'locked' ? 'login-locked' : 'login-failure',
            correlationId: correlationOf(req),
            detail: code === 'locked' ? 'locked' : undefined,
          });
          return translate(res, error);
        }
      })
    )
  );

  // ---- Logout: revokes the presented session. An unknown/invalid token answers the
  // same generic success (nothing to revoke, nothing revealed — idempotent).
  router.post(
    '/api/v1/auth/logout',
    ...limited(
      limiters.write,
      guarded(async (req, res) => {
        const token = bearer(req);
        if (!token) return fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
        try {
          await logout(deps, token);
          audit?.record({ event: 'logout', correlationId: correlationOf(req) });
        } catch {
          // invalid token: idempotent generic success (no oracle)
        }
        return ok(res, {});
      })
    )
  );

  // ---- Logout all: revokes EVERY session of the authenticated account.
  router.post(
    '/api/v1/auth/logout-all',
    ...limited(
      limiters.write,
      guarded(async (req, res) => {
        const token = bearer(req);
        if (!token) return fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
        try {
          const revoked = await logoutAll(deps, token);
          audit?.record({ event: 'logout-all', correlationId: correlationOf(req) });
          return ok(res, { revoked });
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Me: the account behind the presented session (status-checked by requireSession).
  router.get(
    '/api/v1/auth/me',
    guarded(async (req, res) => {
      const token = bearer(req);
      if (!token) return fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
      try {
        const { user, session } = await requireSession(deps, token);
        return ok(res, { user: publicUser(user), session: sessionView(session) });
      } catch (error) {
        return translate(res, error);
      }
    })
  );

  // ---- Change password: CURRENT password required; every OTHER session is revoked.
  router.post(
    '/api/v1/auth/change-password',
    ...limited(
      limiters.write,
      guarded(async (req, res) => {
        const token = bearer(req);
        if (!token) return fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const currentPassword = bodyString(body.currentPassword);
        const newPassword = bodyString(body.newPassword);
        if (!currentPassword || !newPassword)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [
            ...(!currentPassword ? [{ field: 'currentPassword', message: 'required' }] : []),
            ...(!newPassword ? [{ field: 'newPassword', message: 'required' }] : []),
          ]);
        try {
          // Sensitive credential change: the re-authentication of THIS session must be
          // recent (a proof is recorded at session creation and by explicit step-up).
          if (deps.mfa) {
            const { user, session } = await requireSession(deps, token);
            const recent = await hasRecentStepUp(deps.mfa, session.tokenHash);
            if (!recent) return fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.');
            void user;
          }
          await changePassword(deps, token, currentPassword, newPassword);
          if (deps.mfa) {
            // The credential changed: every proof of the account is invalidated, then the
            // just-proven session re-earns its own (the caller JUST proved the password).
            const { session } = await requireSession(deps, token);
            await deleteStepUpsForUser(deps.mfa, session.userId);
            await recordStepUp(deps.mfa, session.userId, session.tokenHash);
          }
          audit?.record({ event: 'password-changed', correlationId: correlationOf(req) });
          return ok(res, {});
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Profile: the OWNER edits their own identity fields. The username, the e-mail
  // and the status are NOT part of a profile patch (sensitive flows instead — U2/U4):
  // first/last name (the display name is DERIVED from them, never stored as authored),
  // the phone and the preferred language. The address is not an account field.
  router.put(
    '/api/v1/auth/profile',
    ...limited(
      limiters.write,
      guarded(async (req, res) => {
        const token = bearer(req);
        if (!token) return fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const patch: import('../user/userRepository').UserProfilePatch = {};
        if (body.firstName !== undefined) {
          const name = normalizeName(body.firstName);
          if (!name)
            return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'firstName', message: 'name' }]);
          patch.firstName = name;
        }
        if (body.lastName !== undefined) {
          const name = normalizeName(body.lastName);
          if (!name)
            return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'lastName', message: 'name' }]);
          patch.lastName = name;
        }
        if (body.phone !== undefined) {
          // An empty string CLEARS the phone (the client contract); a bad value is REFUSED
          // (normalizeUserPhone answers undefined for an unusable value — fail-closed).
          if (typeof body.phone !== 'string')
            return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'phone', message: 'phone' }]);
          const trimmed = body.phone.trim();
          if (trimmed === '') patch.phone = null;
          else {
            const phone = normalizeUserPhone(trimmed);
            if (!phone)
              return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'phone', message: 'phone' }]);
            patch.phone = phone;
          }
        }
        if (body.preferredLanguage !== undefined) {
          const language = normalizePreferredLanguage(body.preferredLanguage);
          if (!language)
            return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [
              { field: 'preferredLanguage', message: 'language' },
            ]);
          patch.preferredLanguage = language;
        }
        try {
          const session = await requireSession(deps, token);
          const updated = await deps.users.updateProfile(session.user.userId, patch);
          if (!updated) return fail(res, 404, 'UNKNOWN_USER', 'Unknown account.');
          audit?.record({ event: 'profile-updated', correlationId: correlationOf(req), userId: updated.userId });
          return ok(res, { user: publicUser(updated) });
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Password reset request: ALWAYS the same generic answer (no enumeration).
  router.post(
    '/api/v1/auth/request-password-reset',
    ...limited(
      limiters.resetRequest,
      guarded(async (req, res) => {
        const identifier = bodyString((req.body ?? {})['identifier']).trim();
        if (!identifier)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [{ field: 'identifier', message: 'required' }]);
        await requestPasswordReset(deps, identifier);
        audit?.record({ event: 'password-reset-requested', correlationId: correlationOf(req) });
        return ok(res, {});
      })
    )
  );

  // ---- Password reset confirmation: single-use token, all sessions revoked after.
  router.post(
    '/api/v1/auth/reset-password',
    ...limited(
      limiters.reset,
      guarded(async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const token = bodyString(body.token);
        const newPassword = bodyString(body.newPassword);
        if (!token || !newPassword)
          return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.', [
            ...(!token ? [{ field: 'token', message: 'required' }] : []),
            ...(!newPassword ? [{ field: 'newPassword', message: 'required' }] : []),
          ]);
        try {
          await resetPassword(deps, token, newPassword);
          audit?.record({ event: 'password-reset', correlationId: correlationOf(req) });
          return ok(res, {});
        } catch (error) {
          return translate(res, error);
        }
      })
    )
  );

  // ---- Password criteria: the client-safe policy subset (registration form).
  router.get(
    '/api/v1/auth/password-criteria',
    guarded(async (_req, res) => {
      const settings = await deps.settings.get();
      return ok(res, {
        criteria: {
          minLength: settings.minPasswordLength,
          requireDigit: settings.requireDigit,
          requireUppercase: settings.requireUppercase,
          requireSpecial: settings.requireSpecial,
        },
      });
    })
  );

  return router;
}
