/**
 * The HTTP bridge of the U2 opaque sessions (L3 stock finalization): the ONLY thing the
 * stock routes need from the authentication domain. The bearer token is an OPAQUE U2
 * token (never stored — only its SHA-256 is); the bridge looks it up through the
 * validated SessionRepository (`findByHash`), enforces the idle window, the absolute
 * window and the revocation, then performs the amortized sliding renewal (`touch`).
 * It returns the authenticated user id — the stock owner (SOC-9) — or null (the route
 * answers 401).
 *
 * Guests have NO U2 account by design: any guest token is simply unknown here (401) —
 * their stock stays on the device. Zero HMAC, zero legacy session: the legacy
 * `verifyUserSessionToken` is untouched and keeps serving the other routes until their
 * own re-wiring (U4/U5 — out of scope). No new secret, no new schema: everything comes
 * from the committed U2 mechanisms (migration 004 owns the `sessions` table).
 */

import type { SecuritySettingsRepository, SessionRepository } from './ports';
import { sha256Hex } from './security';

/** Verifies one bearer token against the U2 opaque sessions: the authenticated user id
 *  (stock owner), or null when the token is not a live session (unknown, revoked,
 *  idle-expired or past the absolute window). Fail-closed by construction. */
export type BearerSessionVerifier = (token: string) => Promise<string | null>;

export function createUserSessionHttpBridge(deps: {
  sessions: SessionRepository;
  settings: SecuritySettingsRepository;
  now?: () => number;
}): { verifyBearerToken: BearerSessionVerifier } {
  const now = (): number => deps.now?.() ?? Date.now();
  return {
    async verifyBearerToken(token) {
      if (typeof token !== 'string' || token.length === 0) return null;
      const tokenHash = sha256Hex(token);
      const t = now();
      const found = await deps.sessions.findByHash(tokenHash);
      if (!found || found.revokedAt !== undefined) return null; // unknown or revoked
      if (Date.parse(found.absoluteExpiresAt) <= t) return null; // absolute window: never renewed
      if (Date.parse(found.expiresAt) <= t) return null; // idle window expired
      // Amortized sliding renewal on activity; a null result means the session died
      // under us (revoked concurrently) — unauthenticated.
      const touched = await deps.sessions.touch(tokenHash, t, await deps.settings.get());
      if (!touched) return null;
      return touched.userId;
    },
  };
}
