import express from 'express';
import rateLimit from 'express-rate-limit';
import type { User } from '@/core/user';
import type { AuthenticationError } from '../ports';
import {
  authenticateCredentials,
  requireSession,
  type AuthDeps,
} from '../service';
import {
  confirmEnrollment,
  createSessionAfterMfa,
  disableMfa,
  finalizeChallenge,
  mfaStatus,
  regenerateRecoveryCodes,
  replaceEnrollment,
  startEnrollment,
  verifyMfaToken,
  hasRecentStepUp,
  recordStepUp,
} from './service';
import type { MfaError, MfaServiceDeps } from './ports';
import { sha256Hex } from './secretBox';

/**
 * The U2 MFA HTTP routes (`/api/v1/auth/mfa/*`): the orchestration lives ENTIRELY in
 * the U2 service — these handlers only translate the contract. The MFA-pending state
 * is the CHALLENGE (single-use, TTL-bounded): it is never a session, `requireSession`
 * never accepts it, and no business route can use it.
 *
 * Rate limits (memory store, single instance; the abstraction is shared): the verify
 * endpoint is the brute-force surface — the tightest budget; every refusal is a
 * GENERIC error (no oracle on codes, secrets or enrollment state).
 */

export interface MfaHttpDeps {
  auth: Pick<AuthDeps, 'users' | 'authentication' | 'settings' | 'sessions'>;
  mfa: MfaServiceDeps;
  audit?: { record(event: { event: string; correlationId: string; userId?: string; detail?: string }): void };
}

const ok = (res: express.Response, data: unknown, status = 200): express.Response =>
  res.status(status).json({ data, meta: {} });

const fail = (res: express.Response, status: number, code: string, message: string): express.Response =>
  res.status(status).json({ error: { code, message, details: null } });

function translate(res: express.Response, error: unknown): express.Response {
  const code = (error as MfaError | AuthenticationError)?.code;
  switch (code) {
    case 'invalid-input':
      return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    case 'locked':
      return fail(res, 423, 'LOCKED', 'The account is temporarily locked.');
    case 'invalid-credentials':
      return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
    case 'forbidden':
      return fail(res, 403, 'FORBIDDEN', 'Not allowed.');
    case 'storage-unavailable':
      return fail(res, 503, 'STORAGE_UNAVAILABLE', 'The authentication storage is unavailable.');
    default:
      return fail(res, 500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  }
}

/** The authenticated caller (a FULL U2 session — a challenge is never a session). */
const sessionUser = async (deps: MfaHttpDeps, req: express.Request): Promise<{ user: User; tokenHash: string } | null> => {
  const header = req.headers.authorization;
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  try {
    const { user } = await requireSession(deps.auth, token);
    return { user, tokenHash: sha256Hex(token) };
  } catch {
    return null;
  }
};

export interface MfaHttpLimits {
  verify?: number; // per 5 min window
  enroll?: number; // per hour
  write?: number; // per hour (regenerate / disable / replace)
  stepUp?: number; // per 15 min
}

export function mfaHttpRoutes(deps: MfaHttpDeps | null, limits?: MfaHttpLimits): express.Router {
  const router = express.Router();
  if (!deps) {
    // Fail-closed: without the MFA runtime, the MFA surface answers uniformly 503 and
    // the privileged gates refuse — never a bypass.
    router.all('/api/v1/auth/mfa/*', (_req, res) => fail(res, 503, 'STORAGE_UNAVAILABLE', 'The authentication storage is unavailable.'));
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
      handler: (_req, res) => fail(res, 429, 'RATE_LIMITED', 'Too many attempts, try later.'),
    });
  const verifyLimiter = lim(5 * 60_000, limits?.verify ?? 10);
  const enrollLimiter = lim(60 * 60_000, limits?.enroll ?? 5);
  const writeLimiter = lim(60 * 60_000, limits?.write ?? 5);
  const stepUpLimiter = lim(15 * 60_000, limits?.stepUp ?? 5);

  const bodyOf = (req: express.Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;
  const stringField = (body: Record<string, unknown>, field: string, max: number): string => {
    const value = body[field];
    return typeof value === 'string' && value.length <= max ? value : '';
  };

  // ---- status (a full session; no secret in the answer, only counts) -------------
  router.get('/api/v1/auth/mfa/status', async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    try {
      return ok(res, await mfaStatus(deps.mfa, caller.user));
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- voluntary enrollment (a FULL session; the pending secret is shown once) ----
  router.post('/api/v1/auth/mfa/enroll/start', enrollLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    try {
      const status = await mfaStatus(deps.mfa, caller.user);
      // A privileged account is ALWAYS enrolled (policy) — replacing goes through
      // the current-code flow; a plain account may enroll at will.
      if (!status.enrolled && status.required) {
        return fail(res, 403, 'FORBIDDEN', 'Not allowed.');
      }
      if (status.enrolled) {
        return fail(res, 409, 'ALREADY_ENROLLED', 'MFA is already enrolled. Use the replacement flow.');
      }
      const started = await startEnrollment(deps.mfa, caller.user);
      audit(req, 'mfa-enroll-start', caller.user.userId);
      return ok(res, started);
    } catch (error) {
      return translate(res, error);
    }
  });

  router.post('/api/v1/auth/mfa/enroll/confirm', verifyLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    const token = stringField(bodyOf(req), 'token', 32);
    if (!token) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    try {
      const status = await mfaStatus(deps.mfa, caller.user);
      if (status.required && !status.enrolled) {
        // A privileged account finalizes enrollment through the login challenge, not
        // through a full session it cannot have yet.
        return fail(res, 403, 'FORBIDDEN', 'Not allowed.');
      }
      const { recoveryCodes } = await confirmEnrollment(deps.mfa, caller.user, token);
      audit(req, 'mfa-enroll-confirmed', caller.user.userId);
      // The confirmation IS a strong proof of this session.
      await recordStepUp(deps.mfa, caller.user.userId, caller.tokenHash);
      return ok(res, { recoveryCodes });
    } catch (error) {
      return translate(res, error);
    }
  });

  /** Renewal: prove the CURRENT secret with a fresh code, then a new pending secret. */
  router.post('/api/v1/auth/mfa/enroll/replace', verifyLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    const token = stringField(bodyOf(req), 'currentToken', 32);
    if (!token) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    try {
      const started = await replaceEnrollment(deps.mfa, caller.user, token);
      audit(req, 'mfa-enroll-replace', caller.user.userId);
      return ok(res, started);
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- login finalization (the challenge → the full session) ----------------------
  router.post('/api/v1/auth/mfa/verify', verifyLimiter, async (req, res) => {
    const body = bodyOf(req);
    const challenge = stringField(body, 'challenge', 512);
    const token = stringField(body, 'code', 32);
    const rememberMe = body.rememberMe === true;
    if (!challenge || !token) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    try {
      // Bounded-retry finalization (audit R-3): the challenge survives an occasional
      // wrong code (within its atomic budget) and is consumed ONLY by a success.
      let finalized: import('@/core/user').User | undefined;
      const { userId } = await finalizeChallenge(deps.mfa, challenge, 'verify', async (challengeUserId) => {
        const user = await deps.auth.users.get(challengeUserId);
        if (!user || user.status !== 'active') return false;
        if (!(await verifyMfaToken(deps.mfa, user, token))) return false;
        finalized = user;
        return true;
      });
      const { token: sessionToken } = await createSessionAfterMfa(deps.auth, deps.mfa, finalized!, rememberMe);
      audit(req, 'mfa-verify-success', userId);
      return ok(res, { token: sessionToken });
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- login-finalization enrollment (a challenge, NOT a full session) -----------
  router.post('/api/v1/auth/mfa/challenge/enroll', verifyLimiter, async (req, res) => {
    const body = bodyOf(req);
    const challenge = stringField(body, 'challenge', 512);
    const token = stringField(body, 'code', 32);
    const rememberMe = body.rememberMe === true;
    if (!challenge || !token) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    try {
      // Bounded-retry finalization (audit R-3): a wrong FIRST code keeps the challenge
      // alive within its budget; the enrollment itself stays atomic (the pending
      // activation is a one-time transition — a concurrent finalization loses it).
      let finalized: import('@/core/user').User | undefined;
      let recoveryCodes: string[] = [];
      const { userId } = await finalizeChallenge(deps.mfa, challenge, 'enroll', async (challengeUserId) => {
        const user = await deps.auth.users.get(challengeUserId);
        if (!user || user.status !== 'active') return false;
        try {
          const confirmed = await confirmEnrollment(deps.mfa, user, token);
          recoveryCodes = confirmed.recoveryCodes;
        } catch (error) {
          if ((error as MfaError)?.code === 'invalid-credentials') return false; // counted
          throw error; // a storage failure is never a wrong code
        }
        finalized = user;
        return true;
      });
      const { token: sessionToken } = await createSessionAfterMfa(deps.auth, deps.mfa, finalized!, rememberMe);
      audit(req, 'mfa-enroll-finalized', userId);
      return ok(res, { token: sessionToken, recoveryCodes });
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- recovery codes regeneration (a full session + recent step-up) --------------
  router.post('/api/v1/auth/mfa/recovery/regenerate', writeLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    try {
      if (!(await hasRecentStepUp(deps.mfa, caller.tokenHash))) {
        return fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.');
      }
      const recoveryCodes = await regenerateRecoveryCodes(deps.mfa, caller.user);
      audit(req, 'mfa-recovery-regenerated', caller.user.userId);
      return ok(res, { recoveryCodes });
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- disable (a full session + RECENT step-up; NEVER for a privileged account) --
  // The second factor of an enrolled account is protected like the other sensitive
  // transitions (audit R-1): a stolen session alone can never shed it.
  router.post('/api/v1/auth/mfa/disable', writeLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    try {
      if (!(await hasRecentStepUp(deps.mfa, caller.tokenHash))) {
        return fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.');
      }
      await disableMfa(deps.mfa, caller.user);
      audit(req, 'mfa-disabled', caller.user.userId);
      return ok(res, {});
    } catch (error) {
      return translate(res, error);
    }
  });

  // ---- step-up (prove the password — and the second factor when enrolled) ---------
  router.post('/api/v1/auth/mfa/step-up', stepUpLimiter, async (req, res) => {
    const caller = await sessionUser(deps, req);
    if (!caller) return fail(res, 401, 'SESSION_INVALID', 'The session is invalid or expired.');
    const body = bodyOf(req);
    const password = typeof body.password === 'string' ? body.password : '';
    const code = stringField(body, 'code', 32);
    if (!password) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid input.');
    try {
      // The password proof (same lockout/generic failure rules as the login).
      await authenticateCredentials(deps.auth, { username: caller.user.username, password });
      // When enrolled, the second factor is REQUIRED for a step-up proof.
      const status = await mfaStatus(deps.mfa, caller.user);
      if (status.enrolled) {
        if (!code || !(await verifyMfaToken(deps.mfa, caller.user, code))) {
          audit(req, 'mfa-stepup-failure', caller.user.userId);
          return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
        }
      }
      await recordStepUp(deps.mfa, caller.user.userId, caller.tokenHash);
      audit(req, 'mfa-stepup', caller.user.userId);
      return ok(res, {});
    } catch (error) {
      return translate(res, error);
    }
  });

  return router;
}
