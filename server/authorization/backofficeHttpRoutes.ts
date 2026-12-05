import express from 'express';
import rateLimit from 'express-rate-limit';
import { ADMIN_PERMISSION, UNLOCK_ACCOUNT_PERMISSION } from '@/core/authorization';
import type { User } from '@/core/user';
import type { AuthorizationReadPort, AuthorizationError } from './ports';
import { grantRoleToUser, revokeRoleFromUser } from './service';
import { requireSession, unlockAccount, type AuthDeps } from '../authentication/service';
import { hasRecentStepUp, loginWithMfa, mfaObligationsSatisfied } from '../authentication/mfa/service';
import type { AuthHttpLimits } from '../authentication/httpRoutes';

/**
 * The BACKOFFICE over U2/U3 (Lot 2 cutover): the legacy env-password HMAC backoffice is
 * GONE. Privileged access = a real U2 session (opaque token, unified `requireSession`)
 * whose account carries the U3 `authorization.manage` permission — checked freshly on
 * EVERY operation, deny-by-default. There is no second secret, no second session system,
 * no legacy alias path, no fallback.
 *
 * MFA: per the validated U2 rules, privileged access requires MFA verification. The TOTP
 * mechanism itself is the dedicated U2 scope (enrollment, recovery codes, encrypted
 * secret) and does NOT exist yet in the codebase; this router therefore creates NO
 * privileged bypass — it reuses the standard U2 login + the U3 permission gates, and the
 * TOTP enforcement lands with the U2 MFA feature on these same gates.
 *
 * Team management goes through U3 only: role grants/revocations are the U3 mutations
 * (guarded critical section, last-admin invariant, system-role protection). There is NO
 * legacy `admins/{uid}` rights writing and NO `publisher`/`manager`/`admin` role mapping.
 */

export interface BackofficeDeps {
  /** U2 (identity + sessions + credentials) */
  auth: Pick<AuthDeps, 'users' | 'authentication' | 'sessions' | 'settings'>;
  /** U3 (permissions — the single authority; mutations go through the service) */
  authorization: AuthorizationReadPort;
  /** U3 mutations (service deps: users + port + critical section) */
  authorizationService: { users: import('../user/userRepository').UserRepository; port: unknown; critical: unknown; now?: () => number };
  audit?: { record(event: { event: string; correlationId: string; userId?: string; detail?: string }): void };
  limits?: AuthHttpLimits;
  /** The U2 MFA runtime (Lot MFA). When absent, the backoffice is FULLY fail-closed:
   *  no privileged access at all (an unprovable obligation is a refusal). */
  mfa?: import('../authentication/mfa/ports').MfaServiceDeps;
}

const publicUser = (user: User) => ({
  userId: user.userId,
  username: user.username,
  displayName: user.displayName,
  status: user.status,
});

const ok = (res: express.Response, data: unknown, status = 200): express.Response =>
  res.status(status).json({ data, meta: {} });

interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

const fail = (res: express.Response, status: number, error: ApiError): express.Response =>
  res.status(status).json({ error: { code: error.code, message: error.message, details: error.details ?? null } });

const bearer = (req: express.Request): string | null => {
  const header = req.headers.authorization;
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
};

export function backofficeHttpRoutes(deps: BackofficeDeps | null): express.Router {
  const router = express.Router();
  if (!deps) {
    router.all('/admin/api/*', (_req, res) =>
      fail(res, 503, { code: 'STORAGE_UNAVAILABLE', message: 'The authentication storage is unavailable.' })
    );
    return router;
  }
  const correlationOf = (req: express.Request): string =>
    typeof req.headers['x-request-id'] === 'string' ? (req.headers['x-request-id'] as string).slice(0, 64) : crypto.randomUUID();
  const audit = (req: express.Request, event: string, userId?: string): void =>
    deps.audit?.record({ event, correlationId: correlationOf(req), userId });

  const lim = (windowMs: number, limit: number): express.RequestHandler =>
    rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) => fail(res, 429, { code: 'RATE_LIMITED', message: 'Too many attempts, try later.' }),
    });

  /** The caller behind a Bearer, when (and only when) ALL the privileged obligations
   *  hold: a live U2 session, the U3 `authorization.manage` permission (deny-by-default,
   *  re-read on every call) AND the MFA policy satisfied (a privileged account is
   *  enrolled; no runtime = refusal). The token hash comes back for the step-up gate. */
  const adminOf = async (req: express.Request): Promise<{ userId: string; user: User; tokenHash: string } | null> => {
    const token = bearer(req);
    if (!token) return null;
    try {
      const { user, session } = await requireSession(deps.auth, token);
      if (!(await deps.authorization.can(user.userId, ADMIN_PERMISSION))) return null;
      if (deps.mfa) {
        const obligations = await mfaObligationsSatisfied(deps.mfa, user);
        if (!obligations) return null;
      } else {
        return null; // no MFA runtime → privileged access is unprovable → refused
      }
      return { userId: user.userId, user, tokenHash: session.tokenHash };
    } catch {
      return null;
    }
  };

  /** Sensitive operations additionally demand a RECENT re-authentication of this very
   *  session (the initial MFA verification counts; it ages out per the policy). */
  const withRecentStepUp = async (
    res: express.Response,
    admin: { userId: string; user: User; tokenHash: string }
  ): Promise<boolean> => {
    if (deps.mfa && (await hasRecentStepUp(deps.mfa, admin.tokenHash))) return true;
    fail(res, 403, { code: 'STEP_UP_REQUIRED', message: 'Recent re-authentication required.' });
    return false;
  };

  // ------------------------------------------------------------------ login (U2 + U3 gate)
  router.post('/admin/api/login', lim(15 * 60_000, deps.limits?.login ?? 5), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) {
      return fail(res, 400, { code: 'VALIDATION_ERROR', message: 'Invalid input.' });
    }
    try {
      const outcome = await loginWithMfa(deps.auth, deps.mfa ?? null, { username, password });
      if (outcome.kind === 'mfa-required') {
        // A challenge is NOT a backoffice token. A privileged account without an
        // enrollment is refused here too (fail-closed): its enrollment goes through
        // the standard U2 login flow, never through the backoffice.
        if (outcome.purpose === 'enroll') {
          audit(req, 'backoffice-login-failure');
          return fail(res, 401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });
        }
        return res.json({ mfaRequired: true, challenge: outcome.challenge, purpose: outcome.purpose });
      }
      if (outcome.kind === 'refused') {
        audit(req, 'backoffice-login-failure');
        return fail(res, 401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });
      }
      if (!(await deps.authorization.can(outcome.user.userId, ADMIN_PERMISSION))) {
        audit(req, 'backoffice-forbidden', outcome.user.userId);
        // Authenticated but NOT an administrator: the generic credential failure keeps
        // the backoffice from revealing which accounts exist.
        return fail(res, 401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });
      }
      audit(req, 'backoffice-login', outcome.user.userId);
      return res.json({
        success: true,
        token: outcome.token,
        expiresAt: Date.parse(outcome.session.expiresAt),
        user: publicUser(outcome.user),
      });
    } catch {
      audit(req, 'backoffice-login-failure');
      return fail(res, 401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });
    }
  });

  // ----------------------------------------------------------------- verify (U2 + U3 gate)
  router.get('/admin/api/verify', async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    const view = await deps.authorization.loadUserAuthorization(admin.userId);
    return res.json({ valid: true, user: publicUser(admin.user), roleIds: view?.roles.map((r) => r.roleId) ?? [] });
  });

  // -------------------------------------------------- team management (U3 mutations ONLY)
  router.get('/admin/api/authorization/users/:userId', lim(60_000, deps.limits?.write ?? 60), async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    const view = await deps.authorization.loadUserAuthorization(String(req.params.userId ?? ''));
    if (!view) return fail(res, 404, { code: 'UNKNOWN_USER', message: 'Unknown account.' });
    return ok(res, { userId: view.userId, roleIds: view.roles.map((r) => r.roleId) });
  });

  router.post('/admin/api/authorization/users/:userId/roles', lim(60_000, deps.limits?.write ?? 60), async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    if (!(await withRecentStepUp(res, admin))) return;
    const roleId = typeof (req.body ?? {}).roleId === 'string' ? ((req.body as Record<string, unknown>).roleId as string) : '';
    if (!roleId) return fail(res, 400, { code: 'VALIDATION_ERROR', message: 'Invalid input.' });
    try {
      await grantRoleToUser(deps.authorizationService as never, admin.userId, String(req.params.userId), roleId);
      audit(req, 'role-granted', admin.userId);
      return ok(res, {});
    } catch (error) {
      return translateAuthorization(res, error);
    }
  });

  router.delete('/admin/api/authorization/users/:userId/roles/:roleId', lim(60_000, deps.limits?.write ?? 60), async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    if (!(await withRecentStepUp(res, admin))) return;
    try {
      await revokeRoleFromUser(deps.authorizationService as never, admin.userId, String(req.params.userId), String(req.params.roleId));
      audit(req, 'role-revoked', admin.userId);
      return ok(res, {});
    } catch (error) {
      return translateAuthorization(res, error);
    }
  });

  // ---------------------------------------------------------- account unlock (U2 + U3 gate)
  router.post('/admin/api/accounts/:userId/unlock', lim(60_000, deps.limits?.write ?? 60), async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    if (!(await withRecentStepUp(res, admin))) return;
    try {
      // The service re-checks the UNLOCK_ACCOUNT_PERMISSION itself (fail-closed).
      await unlockAccount(
        {
          ...deps.auth,
          authorize: async (actor: string, permission: string): Promise<boolean> =>
            permission === UNLOCK_ACCOUNT_PERMISSION ? deps.authorization.can(actor, permission) : false,
        },
        admin.userId,
        String(req.params.userId)
      );
      audit(req, 'account-unlocked', admin.userId);
      return ok(res, {});
    } catch (error) {
      return translateAuthorization(res, error, 'UNKNOWN_USER', 404);
    }
  });

  // ------------------------------------------------- password policy (U2 settings ONLY)
  // The legacy `policy.ts` over the DataStore is GONE: the single source is the U2
  // `SecuritySettingsRepository` (the same settings the services enforce). The response
  // keeps the client shape; the algorithm parameters stay server-side constants.
  router.get('/admin/api/password-policy', async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    const settings = await deps.auth.settings.get();
    return res.json({ ok: true, policy: passwordPolicyOf(settings) });
  });

  router.put('/admin/api/password-policy', lim(60_000, deps.limits?.write ?? 60), async (req, res) => {
    const admin = await adminOf(req);
    if (!admin) return fail(res, 401, { code: 'UNAUTHENTICATED', message: 'Authentication required.' });
    if (!(await withRecentStepUp(res, admin))) return; // security settings = sensitive
    const incoming = (req.body ?? {}).policy as Record<string, unknown> | undefined;
    const minLength = incoming?.min_password_length;
    if (typeof minLength !== 'number' || !Number.isInteger(minLength) || minLength < 8 || minLength > 128) {
      return fail(res, 400, { code: 'VALIDATION_ERROR', message: 'Invalid policy.' });
    }
    const settings = await deps.auth.settings.get();
    await deps.auth.settings.save({
      ...settings,
      minPasswordLength: minLength,
      requireDigit: incoming?.require_digit === true,
      requireUppercase: incoming?.require_uppercase === true,
      requireSpecial: incoming?.require_special === true,
      lockoutMaxAttempts: typeof incoming?.lockout === 'object' && incoming.lockout !== null && typeof (incoming.lockout as Record<string, unknown>).max_attempts === 'number' ? (incoming.lockout as Record<string, unknown>).max_attempts as number : settings.lockoutMaxAttempts,
      lockoutMinutes: typeof incoming?.lockout === 'object' && incoming.lockout !== null && typeof (incoming.lockout as Record<string, unknown>).lock_minutes === 'number' ? (incoming.lockout as Record<string, unknown>).lock_minutes as number : settings.lockoutMinutes,
      lockoutAutoUnlock: typeof incoming?.lockout === 'object' && incoming.lockout !== null ? (incoming.lockout as Record<string, unknown>).auto_unlock !== false : settings.lockoutAutoUnlock,
      updatedAt: new Date().toISOString(),
    });
    audit(req, 'password-policy-updated', admin.userId);
    return res.json({ ok: true });
  });

  return router;
}

/** The client-safe policy shape, served from the U2 security settings. */
function passwordPolicyOf(settings: import('@/core/authentication').SecuritySettings) {
  return {
    algorithm: 'argon2id',
    params: { memoryCost: 65536, timeCost: 3, parallelism: 4 }, // server-side code constants
    min_password_length: settings.minPasswordLength,
    require_digit: settings.requireDigit,
    require_uppercase: settings.requireUppercase,
    require_special: settings.requireSpecial,
    migration: 'auto' as const,
    lockout: { max_attempts: settings.lockoutMaxAttempts, lock_minutes: settings.lockoutMinutes, auto_unlock: settings.lockoutAutoUnlock },
  };
}

/** AuthorizationError / AuthenticationError → stable API errors (internal reason stays internal). */
function translateAuthorization(res: express.Response, error: unknown, unknownCode = 'UNKNOWN_ROLE', unknownStatus = 400): express.Response {
  const code = (error as { code?: string })?.code ?? '';
  switch (code) {
    case 'invalid-input':
      return fail(res, 400, { code: 'VALIDATION_ERROR', message: 'Invalid input.' });
    case 'forbidden':
      return fail(res, 403, { code: 'FORBIDDEN', message: 'Not allowed.' });
    case 'unknown-role':
      return fail(res, unknownStatus, { code: unknownCode, message: 'Unknown role.' });
    case 'unknown-group':
      return fail(res, unknownStatus, { code: 'UNKNOWN_GROUP', message: 'Unknown group.' });
    case 'unknown-user':
      return fail(res, 404, { code: 'UNKNOWN_USER', message: 'Unknown account.' });
    case 'unknown-permission':
      return fail(res, 400, { code: 'UNKNOWN_PERMISSION', message: 'Unknown permission.' });
    case 'system-role':
      return fail(res, 403, { code: 'SYSTEM_ROLE_PROTECTED', message: 'The system role is protected.' });
    case 'last-admin':
      return fail(res, 409, { code: 'LAST_ADMIN', message: 'The last administrator cannot lose its role.' });
    case 'role-name-taken':
      return fail(res, 409, { code: 'ROLE_NAME_TAKEN', message: 'This role name is already used.' });
    case 'storage-unavailable':
      return fail(res, 503, { code: 'STORAGE_UNAVAILABLE', message: 'The storage is unavailable.' });
    default:
      return fail(res, 500, { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
  }
}

export type { AuthorizationError };
