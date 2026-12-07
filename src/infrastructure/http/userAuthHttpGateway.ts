import type {
  AppUser,
  PasswordCriteria,
  RegistrationInput,
  UserAuthError,
  UserAuthGateway,
  UserLoginOutcome,
} from '@/application';
import {
  authHeaders,
  clearUserSession,
  DEFAULT_PASSWORD_CRITERIA,
  fetchPasswordCriteria,
  readUserSession,
  saveUserSession,
} from './userSession';

/**
 * Site authentication against the U2 server (/api/v1/auth/*): the server verifies the
 * credentials (argon2id) and signs the opaque session token; the device only stores that
 * token and asks the server who it belongs to. No account logic on the client.
 *
 * The second factor is honored with the SAME semantics as the backoffice (separate lot):
 * an enrolled account gets NO session at login — the modal collects the code and the
 * login is finalized through /api/v1/auth/mfa/verify. A challenge is never a token.
 */

/** Server failure carrying the domain code the interface translates. */
class HttpAuthError extends Error {
  constructor(
    public code: string,
    public status: number
  ) {
    super(code);
  }
}

/** Contract failures keep the server's code when it is one we translate. */
async function postJson(url: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new HttpAuthError('network', 0);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const carrier = (data.error ?? data) as Record<string, unknown>;
    throw new HttpAuthError(typeof carrier.code === 'string' ? carrier.code : 'unknown', res.status);
  }
  return { status: res.status, data };
}

async function jsonOf(res: Response): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const carrier = (body.error ?? body) as Record<string, unknown>;
    throw new HttpAuthError(typeof carrier.code === 'string' ? carrier.code : 'unknown', res.status);
  }
  return body;
}

const guestUser = (uid: string): AppUser => ({ uid, email: null, isAnonymous: true });

/** The signed-in account of a server profile ({data:{user}} — U2 publicUser). */
function appUserOf(raw: unknown): AppUser | null {
  const user = raw as { userId?: unknown; username?: unknown; email?: unknown } | null | undefined;
  if (typeof user?.userId !== 'string') return null;
  return {
    uid: user.userId,
    username: typeof user.username === 'string' ? user.username : undefined,
    email: typeof user.email === 'string' ? user.email : null,
    isAnonymous: false,
  };
}

let listeners = new Set<(user: AppUser | null) => void>();
let currentUser: AppUser | null = null;
let criteria: PasswordCriteria = DEFAULT_PASSWORD_CRITERIA;
let hydrated = false;

function emit(): void {
  for (const listener of listeners) listener(currentUser);
}

function setSession(
  user: AppUser | null,
  session: { token: string; uid: string; kind: 'guest' | 'client' | 'employee'; expiresAt: number } | null
): void {
  if (session) saveUserSession(session);
  else clearUserSession();
  currentUser = user;
  emit();
}

/** An ISO instant to epoch ms; null when unparseable (kept as a far-future fallback). */
const expiresAtOf = (iso: unknown): number => {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : Date.now() + 24 * 60 * 60 * 1000;
};

/** Signs the obtained token in: fetches the account behind it and stores the session. */
async function signInWithToken(token: string): Promise<void> {
  const res = await fetch('/api/v1/auth/me', { headers: { Authorization: `Bearer ${token}` } });
  const body = (await jsonOf(res)) as { data?: { user?: unknown; session?: { absoluteExpiresAt?: string } } };
  const user = appUserOf(body.data?.user);
  if (!user || res.status !== 200) throw new HttpAuthError('session-invalid', res.status);
  setSession(user, {
    token,
    uid: user.uid,
    kind: 'client',
    expiresAt: expiresAtOf(body.data?.session?.absoluteExpiresAt),
  });
}

/** Reads the stored token back and asks the server who it belongs to (runs once per page). */
async function hydrate(): Promise<void> {
  hydrated = true;
  void fetchPasswordCriteria().then((c) => (criteria = c));
  const session = readUserSession();
  if (!session) {
    currentUser = null;
    emit();
    return;
  }
  if (session.kind === 'guest') {
    currentUser = guestUser(session.uid);
    emit();
    return;
  }
  try {
    const res = await fetch('/api/v1/auth/me', { headers: { Authorization: `Bearer ${session.token}` } });
    if (res.status === 401) {
      // The token is actually dead (expired or revoked): back to the signed-out state.
      clearUserSession();
      currentUser = null;
    } else if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { data?: { user?: unknown } };
      currentUser = appUserOf(body.data?.user);
      // A malformed 200 keeps the stored session: the next page load retries (the
      // token is still signed, the account still exists — a generic failure on the
      // server must not sign the visitor OUT).
    } else {
      // 4xx/5xx other than 401 = the account service is degraded: keep the session.
      currentUser = null;
    }
  } catch {
    // Offline: keep the stored session; the user stays signed in on this device
  }
  emit();
}

/**
 * Site sessions served by our server (port UserAuthGateway), U2-only.
 */
export const userAuthHttpGateway: UserAuthGateway = {
  get minPasswordLength(): number {
    return criteria.minLength;
  },
  async passwordCriteria(): Promise<PasswordCriteria> {
    if (!hydrated) await hydrate();
    return criteria;
  },
  subscribe(listener) {
    listeners.add(listener);
    if (!hydrated) void hydrate();
    else listener(currentUser);
    return () => listeners.delete(listener);
  },
  // Guests stay on the device (their kitchen too): no server identity, no bearer —
  // signing out or registering later replaces this purely local session.
  loginAsGuest: async () => {
    const uid = `guest:${crypto.randomUUID()}`;
    currentUser = guestUser(uid);
    saveUserSession({ token: '', uid, kind: 'guest', expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 });
    emit();
  },
  login: async (username, password): Promise<UserLoginOutcome> => {
    const { data } = await postJson('/api/v1/auth/login', { username, password });
    const inner = (data.data ?? {}) as {
      mfaRequired?: boolean;
      challenge?: string;
      purpose?: string;
      otpauthUri?: string;
      secretBase32?: string;
      token?: string;
    };
    if (inner.mfaRequired === true) {
      // The second factor is due: a challenge is NOT a session — nothing is stored.
      if (typeof inner.challenge !== 'string') throw new HttpAuthError('mfa-invalid-response', 0);
      return {
        ok: 'mfa-required',
        challenge: inner.challenge,
        purpose: inner.purpose === 'enroll' ? 'enroll' : 'verify',
        ...(inner.purpose === 'enroll' ? { otpauthUri: inner.otpauthUri, secretBase32: inner.secretBase32 } : {}),
      };
    }
    // One-step login (a plain account): a session exists from this POST. The answer
    // carries the user and the ABSOLUTE expiry — store it without another round-trip.
    const user = appUserOf((data.data as { user?: unknown }).user);
    if (!user) throw new HttpAuthError('mfa-invalid-response', 0);
    setSession(user, {
      token: String(inner.token ?? ''),
      uid: user.uid,
      kind: 'client',
      expiresAt: expiresAtOf((data.data as { session?: { absoluteExpiresAt?: string } }).session?.absoluteExpiresAt),
    });
    return { ok: 'session' };
  },
  finishMfaLogin: async (challenge: string, code: string): Promise<void> => {
    const { data } = await postJson('/api/v1/auth/mfa/verify', { challenge, code });
    await signInWithToken(String((data.data as { token?: string } | undefined)?.token ?? ''));
  },
  finishMfaEnrollment: async (challenge: string, code: string): Promise<string[]> => {
    const { data } = await postJson('/api/v1/auth/mfa/challenge/enroll', { challenge, code });
    const inner = (data.data ?? {}) as { token?: string; recoveryCodes?: unknown };
    await signInWithToken(String(inner.token ?? ''));
    return Array.isArray(inner.recoveryCodes) ? (inner.recoveryCodes as string[]) : [];
  },
  register: async (input: RegistrationInput) => {
    // A PENDING account: NO session is delivered — the visitor verifies the e-mail first.
    await postJson('/api/v1/auth/register', {
      username: input.username,
      email: input.email,
      password: input.password,
      firstName: input.firstName,
      lastName: input.lastName,
      ...(input.phone ? { phone: input.phone } : {}),
      ...(input.preferredLanguage ? { preferredLanguage: input.preferredLanguage } : {}),
    });
    setSession(null, null); // signing-up over a session (e.g. a guest) ends that device session only
  },
  logout: async () => {
    // The server revocation first (idempotent — an unknown token is still a success);
    // the local state ALWAYS ends, even when the network is down.
    try {
      await fetch('/api/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: '{}',
      });
    } catch {
      /* offline: the session expires server-side, the device is signed out now */
    }
    setSession(null, null);
  },
  errorCode(error: unknown): UserAuthError {
    const code = (error as HttpAuthError)?.code ?? '';
    switch (code) {
      case 'INVALID_CREDENTIALS':
        return 'invalid-credentials';
      case 'EMAIL_TAKEN':
        return 'email-in-use';
      case 'USERNAME_TAKEN':
        return 'username-in-use';
      case 'WEAK_PASSWORD':
        return 'weak-password';
      case 'LOCKED':
        return 'locked';
      case 'TOKEN_INVALID':
        return 'invalid-code';
      case 'STEP_UP_REQUIRED':
        return 'reauth-required';
      case 'SESSION_INVALID':
      case 'UNAUTHENTICATED':
        return 'invalid-credentials';
      case 'network':
        return 'network';
      case 'auth_unconfigured':
      case 'STORAGE_UNAVAILABLE':
        return 'disabled';
      default:
        // Too many requests and anything unexpected come from the HTTP status
        return (error as HttpAuthError)?.status === 429 ? 'too-many-attempts' : 'unknown';
    }
  },
  // The super admin signs in through the backoffice session, never through this gateway
  isSuperAdminAccount: (user) => user.uid === 'super-admin',
  changePassword: async (currentPassword, newPassword) => {
    // The server needs the session: only the signed-in account changes its own password
    let res: Response;
    try {
      res = await fetch('/api/v1/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
    } catch {
      throw new HttpAuthError('network', 0);
    }
    await jsonOf(res); // STEP_UP_REQUIRED (403) surfaces as 'reauth-required'
  },
  proveStepUp: async (password: string, code: string | null) => {
    // Explicit re-authentication of THIS session (the server refuses a stale proof).
    // Confusion guard: this endpoint NEVER creates a session (login and step-up are
    // two different things) — it only records the recent proof of the current one.
    await postJson('/api/v1/auth/mfa/step-up', { password, ...(code ? { code } : {}) });
  },
  requestPasswordReset: async (identifier: string) => {
    // ALWAYS the same generic answer server-side (no enumeration), even for the network
    await postJson('/api/v1/auth/request-password-reset', { identifier });
  },
  resetPassword: async (token: string, newPassword: string) => {
    await postJson('/api/v1/auth/reset-password', { token, newPassword });
  },
  verifyRegistration: async (token: string) => {
    await postJson('/api/v1/auth/verify-email', { token });
  },
  resendRegistrationVerification: async (email: string) => {
    // The server field is `identifier` (username OR e-mail) — never an oracle.
    await postJson('/api/v1/auth/resend-verification', { identifier: email });
  },
};

/** Clears the in-memory session state (tests only: the page never resets it). */
export function _resetUserAuthGatewayForTests(): void {
  listeners = new Set();
  currentUser = null;
  criteria = DEFAULT_PASSWORD_CRITERIA;
  hydrated = false;
}
