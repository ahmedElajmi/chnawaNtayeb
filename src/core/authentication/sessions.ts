/**
 * The pure session rules (U2, validated cadrage): idle expiry vs ABSOLUTE expiry are two
 * distinct mechanisms; remember-me never exceeds the absolute duration; a revoked or
 * expired session is simply not a session. No storage, no crypto, no clock — everything
 * is injected.
 */

import type { Instant } from '../user/types';
import type { SecuritySettings, SessionRecord } from './types';

const minutes = (n: number): number => n * 60_000;
const hours = (n: number): number => minutes(n * 60);
const days = (n: number): number => hours(n * 24);
const iso = (ms: number): Instant => new Date(ms).toISOString();

export interface ComputedSessionWindow {
  expiresAt: Instant;
  absoluteExpiresAt: Instant;
}

/** The window of a NEW session. Remember-me extends BOTH windows to the remember
 *  duration (a remembered session stays bounded — never unlimited); the idle window is
 *  clamped to the absolute when a configuration would set it past it. */
export function computeSessionWindow(
  now: number,
  rememberMe: boolean,
  settings: Pick<SecuritySettings, 'sessionInactivityMinutes' | 'sessionAbsoluteHours' | 'sessionRememberDays'>
): ComputedSessionWindow {
  const absoluteMs = rememberMe ? days(settings.sessionRememberDays) : hours(settings.sessionAbsoluteHours);
  const idleMs = Math.min(
    rememberMe ? days(settings.sessionRememberDays) : minutes(settings.sessionInactivityMinutes),
    absoluteMs
  );
  return { expiresAt: iso(now + idleMs), absoluteExpiresAt: iso(now + absoluteMs) };
}

/** The idle expiry AFTER activity: never past the session's own absolute expiry. */
export function refreshedExpiry(
  now: number,
  session: Pick<SessionRecord, 'rememberMe' | 'absoluteExpiresAt'>,
  settings: Pick<SecuritySettings, 'sessionInactivityMinutes' | 'sessionRememberDays'>
): Instant {
  const idleMs = session.rememberMe ? days(settings.sessionRememberDays) : minutes(settings.sessionInactivityMinutes);
  return iso(Math.min(now + idleMs, Date.parse(session.absoluteExpiresAt)));
}

export type SessionInvalidReason = 'idle-expired' | 'absolute-expired' | 'revoked';

/** Whether the session may authenticate its user (internal check — the callers never
 *  expose WHICH reason failed, no state oracle). */
export function sessionInvalidReason(
  session: Pick<SessionRecord, 'revokedAt' | 'expiresAt' | 'absoluteExpiresAt'>,
  now: number
): SessionInvalidReason | null {
  if (session.revokedAt !== undefined && session.revokedAt !== null) return 'revoked';
  if (Date.parse(session.absoluteExpiresAt) <= now) return 'absolute-expired';
  if (Date.parse(session.expiresAt) <= now) return 'idle-expired';
  return null;
}

/** Whether a token timestamp is past its TTL. */
export function tokenExpired(expiresAt: Instant, now: number): boolean {
  return Date.parse(expiresAt) <= now;
}
