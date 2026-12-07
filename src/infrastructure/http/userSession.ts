/**
 * Session of the site visitor on the device (guests, clients, employees).
 *
 * The browser never decides who is signed in: it only stores the signed token returned by
 * the server and sends it to /api/auth/me, which answers with the account it belongs to.
 * localStorage keeps the visitor signed in across app restarts (the PWA use case); the
 * expiry mirrors the token lifetime so a stale session is dropped without a round trip.
 */

import type { PasswordCriteria } from '@/application';

export type UserSessionKind = 'guest' | 'client' | 'employee';

interface StoredUserSession {
  token: string;
  /** uid of the session owner (guests keep their `guest:<random>` sub) */
  uid: string;
  kind: UserSessionKind;
  /** ms since epoch; a past value means the session is dropped */
  expiresAt: number;
}

const KEY = 'user_session';

export function readUserSession(): StoredUserSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredUserSession>;
    if (
      typeof parsed.token !== 'string' ||
      typeof parsed.uid !== 'string' ||
      (parsed.kind !== 'guest' && parsed.kind !== 'client' && parsed.kind !== 'employee') ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }
    if (parsed.expiresAt <= Date.now()) {
      clearUserSession();
      return null;
    }
    return parsed as StoredUserSession;
  } catch {
    return null;
  }
}

export function saveUserSession(session: {
  token: string;
  uid: string;
  kind: UserSessionKind;
  expiresAt: number;
}): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    /* private mode: the session lives for the tab only */
  }
}

export function clearUserSession(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clean */
  }
}

/** Sends the stored session to an endpoint; null when the visitor has none. */
export function authHeaders(): Record<string, string> {
  const session = readUserSession();
  return session ? { Authorization: `Bearer ${session.token}` } : {};
}

/* The ADDRESS of the checkout is a DEVICE field: it lives in localStorage (never in the
 * U2 account — the server identity carries no address), and the profile gateway merges
 * it back in when it renders the account profile. */

const ADDRESS_KEY = 'profile_address';

/** The address saved on THIS device, or null when none was stored (or it is corrupt). */
export function readDeviceAddress<T>(): T | null {
  try {
    const raw = localStorage.getItem(ADDRESS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Replaces the device address (null clears it). Never throws: a full/quota-broken
 *  storage is not worth blocking the edition of the profile. */
export function saveDeviceAddress<T>(address: T | null): void {
  try {
    if (address === null) localStorage.removeItem(ADDRESS_KEY);
    else localStorage.setItem(ADDRESS_KEY, JSON.stringify(address));
  } catch {
    // the device storage stays best-effort (private mode, quota) — the account is intact
  }
}

/** Client-safe password criteria served by /api/auth/password-criteria. */
export const DEFAULT_PASSWORD_CRITERIA: PasswordCriteria = {
  minLength: 8,
  digit: false,
  uppercase: false,
  special: false,
};

export async function fetchPasswordCriteria(): Promise<PasswordCriteria> {
  try {
    const res = await fetch('/api/v1/auth/password-criteria');
    if (!res.ok) return DEFAULT_PASSWORD_CRITERIA;
    const data = (await res.json()) as { data?: { criteria?: Record<string, unknown> } };
    const c = data.data?.criteria ?? {};
    return {
      minLength: typeof c.minLength === 'number' && c.minLength > 0 ? c.minLength : DEFAULT_PASSWORD_CRITERIA.minLength,
      digit: c.requireDigit === true,
      uppercase: c.requireUppercase === true,
      special: c.requireSpecial === true,
    };
  } catch {
    return DEFAULT_PASSWORD_CRITERIA;
  }
}
