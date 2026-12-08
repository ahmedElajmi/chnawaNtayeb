import type express from 'express';
import { ADMIN_PERMISSION, CATALOG_PUBLISH_PERMISSION, CONTENT_MANAGE_PERMISSION } from '@/core/authorization';
import type { AuthorizationReadPort } from './ports';

/**
 * The HTTP identity of the cutover (Lot 2): the SESSION comes from U2 (the opaque
 * `BearerSessionVerifier` — requireSession: existence, revocation, windows, ACCOUNT
 * STATUS) and the RIGHTS come from U3 (the `AuthorizationReadPort`, deny-by-default).
 * There is NO second authentication mechanism and NO legacy role mapping: the old
 * `publisher` / `manager` / `admin` rights contract is GONE — the permissions carry the
 * granularity now, straight from the U3 registry.
 *
 * Semantics kept for the migrated routes (the `Identity` shape is unchanged):
 * - a visitor (no session, revoked/expired session, non-active account) is read-only
 *   on the public collections;
 * - a holder of `authorization.manage` (an administrator — the Super Admin by design)
 *   owns everything (owner ⇒ publish + manage, the historical owner semantics);
 * - `catalog.publish` grants catalog publishing; `content.manage` grants content and
 *   team-record management — both DENIED by default (unknown permission or user ⇒ false,
 *   decided freshly by U3, no cache, no route-side shortcut).
 */

export interface Identity {
  /** An administrator of the system (`authorization.manage` holder) */
  owner: boolean;
  canPublish: boolean;
  canManage: boolean;
  /**
   * The authenticated account's uid, when the resolver proved a session. ABSENT for a
   * visitor. Used only by the owner-scoped feeds (the stock): the feed rows of that
   * account — the uid is proven by the same session check, never by any payload.
   * Additive (GO L1): every existing consumer ignores it.
   */
  uid?: string;
}

export const VISITOR_IDENTITY: Identity = { owner: false, canPublish: false, canManage: false };

/** A bound identity resolver: one route call, one Identity. */
export type IdentityResolver = (req: express.Request) => Promise<Identity>;

/** The single Bearer verifier of the platform (the unified U2 `requireSession`). */
export type BearerSessionVerifier = (token: unknown) => Promise<string | null>;

export function createU3IdentityResolver(deps: {
  verifyBearerToken: BearerSessionVerifier;
  authorization: AuthorizationReadPort;
}): IdentityResolver {
  return async function resolveIdentity(req: express.Request): Promise<Identity> {
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return VISITOR_IDENTITY;
    let userId: string | null = null;
    try {
      userId = await deps.verifyBearerToken(token);
    } catch {
      return VISITOR_IDENTITY; // fail-closed: a storage failure is never an authorization
    }
    if (!userId) return VISITOR_IDENTITY;
    const owner = await deps.authorization.can(userId, ADMIN_PERMISSION);
    if (owner) return { owner: true, canPublish: true, canManage: true, uid: userId };
    const [canPublish, canManage] = await Promise.all([
      deps.authorization.can(userId, CATALOG_PUBLISH_PERMISSION),
      deps.authorization.can(userId, CONTENT_MANAGE_PERMISSION),
    ]);
    return { owner: false, canPublish, canManage, uid: userId };
  };
}
