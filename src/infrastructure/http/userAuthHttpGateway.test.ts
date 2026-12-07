import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetUserAuthGatewayForTests, userAuthHttpGateway } from './userAuthHttpGateway';

/**
 * Unit tests of the site gateway against the REAL /api/v1/auth contract shapes
 * (the envelope {data} of the server, the U2 publicUser, the MFA challenge outcome).
 * The endpoints are stubbed here only to isolate the mapping; the REAL gateway-to-
 * server integration runs in the dedicated integration suite (no endpoint mocks).
 */

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

const USER = { userId: 'u1', username: 'amine', email: 'amine@b.co', displayName: 'Amine', status: 'active' };

/** The one-step login answer of the server: {data:{token,user,session}}. */
const loginAnswer = (token = 'tok') =>
  jsonResponse(200, {
    data: {
      token,
      user: USER,
      session: {
        expiresAt: new Date().toISOString(),
        absoluteExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    },
  });

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The tests run without localStorage: sessions live in the gateway memory only. */
describe('site sessions against the U2 contract', () => {
  beforeEach(() => {
    _resetUserAuthGatewayForTests();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts signed out, then serves the live password criteria (camelCase U2 shape)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/v1/auth/password-criteria'
          ? jsonResponse(200, {
              data: { criteria: { minLength: 10, requireDigit: true, requireUppercase: false, requireSpecial: false } },
              meta: {},
            })
          : jsonResponse(404, {})
      )
    );
    const seen: unknown[] = [];
    userAuthHttpGateway.subscribe((user) => seen.push(user));
    await tick();
    expect(seen[0]).toBeNull();
    expect(await userAuthHttpGateway.passwordCriteria()).toEqual({
      minLength: 10,
      digit: true,
      uppercase: false,
      special: false,
    });
    expect(userAuthHttpGateway.minPasswordLength).toBe(10);
  });

  it('signs in from the one-step answer ({data} envelope) and emits the account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/login') return loginAnswer();
        if (url === '/api/v1/auth/password-criteria')
          return jsonResponse(200, { data: { criteria: { minLength: 8 } } });
        throw new Error('unexpected ' + url);
      })
    );
    const seen: unknown[] = [];
    userAuthHttpGateway.subscribe((user) => seen.push(user));
    await tick();
    const outcome = await userAuthHttpGateway.login('amine', 'pw');
    expect(outcome).toEqual({ ok: 'session' });
    expect(seen.at(-1)).toMatchObject({ uid: 'u1', email: 'amine@b.co', isAnonymous: false });
    await userAuthHttpGateway.logout();
    expect(seen.at(-1)).toBeNull();
  });

  it('an enrolled account gets a CHALLENGE and no session — finalize creates it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/v1/auth/login')
          return jsonResponse(200, { data: { mfaRequired: true, challenge: 'c1', purpose: 'verify' }, meta: {} });
        if (url === '/api/v1/auth/mfa/verify') {
          expect(JSON.parse(String(init?.body))).toEqual({ challenge: 'c1', code: '123456' });
          return jsonResponse(200, { data: { token: 'tok2' }, meta: {} });
        }
        if (url === '/api/v1/auth/me')
          return jsonResponse(200, {
            data: {
              user: USER,
              session: {
                expiresAt: new Date().toISOString(),
                absoluteExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              },
            },
            meta: {},
          });
        if (url === '/api/v1/auth/password-criteria')
          return jsonResponse(200, { data: { criteria: { minLength: 8 } }, meta: {} });
        throw new Error('unexpected ' + url);
      })
    );
    const seen: unknown[] = [];
    userAuthHttpGateway.subscribe((user) => seen.push(user));
    await tick();
    const outcome = await userAuthHttpGateway.login('amine', 'pw');
    expect(outcome).toEqual({ ok: 'mfa-required', challenge: 'c1', purpose: 'verify' });
    // NO session before the second factor: the account is still signed out
    expect(seen.at(-1)).toBeNull();
    await userAuthHttpGateway.finishMfaLogin('c1', '123456');
    expect(seen.at(-1)).toMatchObject({ uid: 'u1', isAnonymous: false });
  });

  it('keeps guests on their device identity (no server round-trip, no bearer)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/password-criteria')
          return jsonResponse(200, { data: { criteria: { minLength: 8 } }, meta: {} });
        throw new Error('unexpected ' + url);
      })
    );
    const seen: unknown[] = [];
    userAuthHttpGateway.subscribe((user) => seen.push(user));
    await tick();
    await userAuthHttpGateway.loginAsGuest();
    const guest = seen.at(-1) as { uid: string; isAnonymous: boolean; email: string | null } | undefined;
    expect(guest?.isAnonymous).toBe(true);
    expect(guest?.email).toBeNull();
    expect(guest?.uid.startsWith('guest:')).toBe(true);
  });

  it('translates the server error codes of the U2 contract', async () => {
    const calls: Array<[number, string]> = [
      [401, 'INVALID_CREDENTIALS'],
      [423, 'LOCKED'],
      [409, 'USERNAME_TAKEN'],
      [400, 'WEAK_PASSWORD'],
    ];
    for (const [status, code] of calls) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(status, { error: { code, message: 'x', details: null } }))
      );
      let failure: unknown = null;
      await userAuthHttpGateway.login('amine', 'pw').catch((err) => (failure = err));
      const mapped = userAuthHttpGateway.errorCode(failure);
      expect(['invalid-credentials', 'locked', 'username-in-use', 'weak-password']).toContain(mapped);
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(429, {}))
    );
    let failure: unknown = null;
    await userAuthHttpGateway.login('amine', 'pw').catch((err) => (failure = err));
    expect(userAuthHttpGateway.errorCode(failure)).toBe('too-many-attempts');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      })
    );
    await userAuthHttpGateway.login('amine', 'pw').catch((err) => (failure = err));
    expect(userAuthHttpGateway.errorCode(failure)).toBe('network');
  });

  it('sends the change through the server with the U2 field names', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe('/api/v1/auth/change-password');
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ currentPassword: 'old', newPassword: 'new' });
        return jsonResponse(200, { data: {}, meta: {} });
      })
    );
    await expect(userAuthHttpGateway.changePassword('old', 'new')).resolves.toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'x', details: null } }))
    );
    await expect(userAuthHttpGateway.changePassword('wrong', 'new')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
  });
});
