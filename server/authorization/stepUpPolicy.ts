import type express from 'express';
import { hasRecentStepUp, mfaObligationsSatisfied } from '../authentication/mfa/service';
import type { MfaServiceDeps } from '../authentication/mfa/ports';
import type { BearerSessionResolver } from '../authentication/sessionHttp';

/**
 * The CENTRAL server-side policy for the SENSITIVE privileged mutations (audit R-2):
 * a live U2 session (validated HERE, freshly — revocation, windows, account status),
 * the U3 permission (re-read by the identity resolver on every call), the MFA
 * obligations SATISFIED (a privileged account is enrolled — an unprovable state is a
 * refusal) and a RECENT re-authentication of THIS session (bound to the session token
 * hash, aged out server-side). No client flag is ever trusted; there is no bypass and
 * no alternative endpoint.
 *
 * Mounted on: `workspace/publish`, `workspace/unpublish`, `workspace/import`,
 * `settings/publish` — the operations that reach the PUBLIC catalog or the shared
 * configuration. WITHOUT an MFA runtime the guard refuses (fail-closed): a sensitive
 * privileged mutation can never be proven safe.
 */

export type SensitiveStepUpGuard = (req: express.Request, res: express.Response) => Promise<boolean>;

export function createSensitiveStepUpGuard(deps: {
  mfa: MfaServiceDeps | null;
  verifyBearerSession: BearerSessionResolver;
  fail: (res: express.Response, status: number, code: string, message: string) => express.Response;
}): SensitiveStepUpGuard {
  return async function requireSensitiveStepUp(req, res): Promise<boolean> {
    if (!deps.mfa) {
      deps.fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.');
      return false;
    }
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) {
      deps.fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.');
      return false;
    }
    try {
      const live = await deps.verifyBearerSession(token);
      if (!live) {
        deps.fail(res, 401, 'UNAUTHENTICATED', 'Authentication required.'); // revoked/expired/disabled
        return false;
      }
      if (!(await mfaObligationsSatisfied(deps.mfa, live.user))) {
        deps.fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.'); // a privileged account MUST be enrolled
        return false;
      }
      if (!(await hasRecentStepUp(deps.mfa, live.tokenHash))) {
        deps.fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.');
        return false;
      }
      return true;
    } catch {
      deps.fail(res, 403, 'STEP_UP_REQUIRED', 'Recent re-authentication required.'); // a storage failure is never an authorization
      return false;
    }
  };
}
