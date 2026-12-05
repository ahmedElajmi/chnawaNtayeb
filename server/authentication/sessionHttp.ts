import { requireSession } from './service';
import type { UserRepository } from '../user/userRepository';
import type { SecuritySettingsRepository, SessionRepository } from './ports';

/**
 * The U2 OPAQUE session bridge for HTTP Bearer tokens (Stock L3, unified in U4 Lot 1):
 * the session check is DELEGATED to the U2 service `requireSession` — the one and only
 * implementation. It verifies the session existence, revocation, the idle and absolute
 * windows, renews the sliding idle window (amortized touch) and — since the Lot 1
 * unification — the ACCOUNT STATUS (a disabled/deleted account cannot keep an
 * authenticated access; the session is revoked on the spot). No session logic lives
 * here; a fail-closed `null` covers every refusal (unknown token, guest, invalid
 * session, non-active account). No fallback to the legacy HMAC, ever.
 */

/** The resolved owner of a live session (the subject the routes may act on). */
export type BearerSessionVerifier = (token: unknown) => Promise<string | null>;

/** The FULL resolution of a live session (the sensitive-mutation policy needs the
 *  account AND the session's token hash — the same `requireSession`, no second
 *  mechanism, no weaker check). */
export type BearerSessionResolver = (token: unknown) => Promise<{ user: import('@/core/user').User; tokenHash: string } | null>;

export function createUserSessionHttpBridge(deps: {
  users: UserRepository;
  sessions: SessionRepository;
  settings: SecuritySettingsRepository;
  now?: () => number;
}): { verifyBearerToken: BearerSessionVerifier; verifyBearerSession: BearerSessionResolver } {
  return {
    async verifyBearerToken(token: unknown): Promise<string | null> {
      if (typeof token !== 'string' || token.length === 0) return null;
      try {
        const { user } = await requireSession(deps, token);
        return user.userId;
      } catch {
        return null; // fail-closed: every refusal (invalid, expired, revoked, disabled) is the same
      }
    },
    async verifyBearerSession(token: unknown) {
      if (typeof token !== 'string' || token.length === 0) return null;
      try {
        const { user, session } = await requireSession(deps, token);
        return { user, tokenHash: session.tokenHash };
      } catch {
        return null; // fail-closed: every refusal is the same
      }
    },
  };
}
