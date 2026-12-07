import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountProfileHttpGateway } from './accountProfileHttpGateway';
import { _resetUserAuthGatewayForTests } from './userAuthHttpGateway';
import { saveUserSession } from './userSession';
import type { UserProfile } from '@/core/accounts';

/** The tests run without a browser: an in-memory localStorage backs the session storage. */
function stubLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
}

const CLIENT_SESSION = { token: 'tok', uid: 'u1', kind: 'client' as const, expiresAt: Date.now() + 60_000 };

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

/** The U2 publicUser shape ({data:{user}} envelope). */
const USER = {
  userId: 'u1',
  username: 'amine',
  email: 'amine@b.co',
  firstName: 'Amine',
  lastName: 'Ben Salah',
  displayName: 'Amine Ben Salah',
  phone: '+21620123456',
  preferredLanguage: 'fr',
  status: 'active',
};

describe('account profile through the server (U2 contract)', () => {
  beforeEach(() => _resetUserAuthGatewayForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('reads the profile of the session owner only', async () => {
    stubLocalStorage();
    saveUserSession(CLIENT_SESSION);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        expect(url).toBe('/api/v1/auth/me');
        return jsonResponse(200, { data: { user: USER }, meta: {} });
      })
    );
    const read = await accountProfileHttpGateway.read('u1');
    expect(read).toMatchObject({ displayName: 'Amine Ben Salah', phone: '+21620123456', email: 'amine@b.co' });
    await expect(accountProfileHttpGateway.read('someone-else')).resolves.toBeNull();
  });

  it('reads nothing without a session', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', undefined);
    await expect(accountProfileHttpGateway.read('u1')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('writes the identity fields to the server and keeps the address on the device', async () => {
    stubLocalStorage();
    saveUserSession(CLIENT_SESSION);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        expect(init?.method).toBe('PUT');
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.firstName).toBe('Amine');
        expect(body.lastName).toBe('Ben Salah');
        expect(body.phone).toBe('+21620123456');
        expect(body.preferredLanguage).toBe('fr');
        return jsonResponse(200, { data: { user: USER }, meta: {} });
      })
    );
    await expect(
      accountProfileHttpGateway.write({
        ...USER,
        uid: 'u1',
        type: 'client',
        isAnonymous: false,
      } as unknown as UserProfile)
    ).resolves.toBe(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(400, { error: { code: 'VALIDATION_ERROR', message: 'x', details: null } }))
    );
    await expect(
      accountProfileHttpGateway.write({
        ...USER,
        uid: 'u1',
        type: 'client',
        isAnonymous: false,
      } as unknown as UserProfile)
    ).resolves.toBe(false);
  });
});
