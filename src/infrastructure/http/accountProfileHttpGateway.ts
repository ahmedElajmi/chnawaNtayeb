import { resolveUserProfile, type UserProfile } from '@/core/accounts';
import type { AccountProfileRepository } from '@/application';
import { authHeaders, readDeviceAddress, saveDeviceAddress } from './userSession';

/**
 * Profile of the signed-in account against the U2 server: the read comes from
 * /api/v1/auth/me (the session decides whose profile it is), the write goes to
 * /api/v1/auth/profile where the patch is revalidated before the user record changes.
 *
 * The U2 account stores the identity the core User defines: the first and last names
 * (the display name is DERIVED from them, never authored), the phone, the preferred
 * language. The ADDRESS is a device field (checkout convenience) — it lives in
 * localStorage, never in the account.
 */

/** U2 publicUser → the site profile shape; the device address is merged back in. */
function profileOf(raw: unknown): UserProfile | null {
  const user = raw as {
    userId?: unknown;
    email?: unknown;
    firstName?: unknown;
    lastName?: unknown;
    displayName?: unknown;
    phone?: unknown;
    preferredLanguage?: unknown;
  } | null;
  if (typeof user?.userId !== 'string') return null;
  const profile: UserProfile = resolveUserProfile({
    uid: user.userId,
    type: 'client',
    isAnonymous: false,
    ...(typeof user.email === 'string' ? { email: user.email } : {}),
    ...(typeof user.displayName === 'string' ? { displayName: user.displayName } : {}),
    ...(typeof user.phone === 'string' ? { phone: user.phone } : {}),
    ...(typeof user.preferredLanguage === 'string' ? { preferredLanguage: user.preferredLanguage } : {}),
  })!;
  profile.firstName = typeof user.firstName === 'string' ? user.firstName : undefined;
  profile.lastName = typeof user.lastName === 'string' ? user.lastName : undefined;
  const device = readDeviceAddress<UserProfile['address']>();
  if (device) profile.address = device;
  return profile;
}

/** Profile of the signed-in account served by the server (port AccountProfileRepository). */
export const accountProfileHttpGateway: AccountProfileRepository = {
  read: async (uid) => {
    const session = authHeaders();
    if (!session.Authorization) return null; // guests and signed-out visitors have no profile
    try {
      const res = await fetch('/api/v1/auth/me', { headers: session });
      if (!res.ok) return null;
      const body = (await res.json().catch(() => ({}))) as { data?: { user?: unknown } };
      const profile = profileOf(body.data?.user);
      // The session owner only: a mismatch (re-login elsewhere) shows no profile
      return profile && profile.uid === uid && !profile.isAnonymous ? profile : null;
    } catch {
      return null;
    }
  },
  write: async (profile: UserProfile) => {
    // The device address first, then the account fields the U2 contract carries.
    saveDeviceAddress(profile.address ?? null);
    try {
      const res = await fetch('/api/v1/auth/profile', {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(profile.firstName ? { firstName: profile.firstName } : {}),
          ...(profile.lastName ? { lastName: profile.lastName } : {}),
          ...(profile.phone ? { phone: profile.phone } : { phone: '' }), // empty string = the phone is CLEARED
          ...(profile.preferredLanguage ? { preferredLanguage: profile.preferredLanguage } : {}),
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },
};
