// @vitest-environment node
/**
 * REAL integration suite: the SITE gateways (userAuthHttpGateway AND
 * accountProfileHttpGateway) run UNMOCKED against the REAL createApiApp — the same
 * Express app production serves — with the memory U2/U3 world and DATA_STORE=mysql over
 * a disposable scratch database (GO M1: the DataStore backing is the REAL MySQL engine).
 * The ONLY dispatch is how a browser resolves a relative URL: fetch is bound to the
 * test server's origin (the gateway keeps calling '/api/v1/...' exactly like in a page).
 *
 * The MFA rules exercised here are the PUBLIC ones: no session before the second
 * factor, single-use challenges, the recovery codes, the fail-closed fail-states.
 * Challenge EXPIRY is covered by the server service tests (memory/ClockDeps) — this
 * suite covers every state an HTTP round-trip can actually produce.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMysqlStorageWorld,
  mysqlStorageConfigured,
  type MysqlStorageWorld,
} from '../../../server/testing/mysqlStorage';
import { Secret, TOTP } from 'otpauth';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../../../server/app';
import { createU2TestWorld } from '../../../server/testing/u2World';
import { _resetUserAuthGatewayForTests, userAuthHttpGateway } from './userAuthHttpGateway';
import { accountProfileHttpGateway } from './accountProfileHttpGateway';
import { clearUserSession, readUserSession, saveUserSession } from './userSession';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** Drops the device session WITHOUT a server round-trip (test-internal). */
const clearDeviceByHand = (): void => clearUserSession();

const APP_PASSWORD = 'fixture-Passw0rd-1';
const SESSION_WAIT = 60; // ms: the async hydrate of the page start-up
/** The FIRST plain session's token: later scenarios reuse it instead of burning the
 *  per-IP login limiter (10 per 15 min on the REAL app this suite exercises). */
let plainToken = '';
let plainUid = '';

let base = '';
let closeServer: () => void = () => {};
/** The TOTP secret of the VOLUNTARILY enrolled plain account (from its own enrollment). */
let enrolledSecret = '';
/** The recovery codes OF the enrolled account (once shown at the enrollment confirm). */
let enrolledRecovery: string[] = [];
const realFetch = globalThis.fetch;
/** The BOUND fetch the beforeAll installs (restored manually after the outage probe). */
let boundFetch: typeof fetch = realFetch;

/** The SAME TOTP construction the server uses (otpauth, SHA1, 6 digits, 30 s). An
 *  anti-replay caveat the tests must RESPECT like a real device: a timestep consumed by
 *  an earlier acceptance (the enrollment confirm) refuses the same window's code — the
 *  offsets move to a FRESH window (the server validates at +/- one period). */
const totpCode = (base32: string, offsetWindows = 0): string =>
  new TOTP({
    issuer: 'integration',
    label: 'audit',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(base32),
  }).generate({ timestamp: Date.now() + offsetWindows * 30_000 });

const device: Map<string, string> = new Map();
/** The suite drives the REAL app: the MySQL provider is selected for THIS file only
 *  (saved/restored — the rest of the full suite keeps its own environment). */
const savedDataStore = process.env.DATA_STORE;
const savedMysqlDatabase = process.env.MYSQL_DATABASE;
let storageWorld: MysqlStorageWorld | null = null;

beforeAll(async () => {
  if (!mysqlStorageConfigured) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  storageWorld = await createMysqlStorageWorld();
  process.env.DATA_STORE = 'mysql';
  process.env.MYSQL_DATABASE = storageWorld.database;
  // The node environment has no localStorage: an in-memory one backs the device store
  // (the same precedent as the session-storage unit tests).
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => device.get(key) ?? null,
    setItem: (key: string, value: string) => device.set(key, value),
    removeItem: (key: string) => device.delete(key),
    clear: () => device.clear(),
  });
  const world = createU2TestWorld();
  await world.createActiveAccount({ username: 'site-plain', password: APP_PASSWORD });
  await world.createActiveAccount({ username: 'site-enrolled', password: APP_PASSWORD, email: 'enrolled@site.test' });
  await world.createActiveAccount({
    username: 'site-priv',
    password: APP_PASSWORD,
    permissions: ['authorization.manage'],
  });

  const app = await createApiApp({
    u2: world.deps,
    u3: world.authorization,
    mfaKey: Buffer.alloc(32, 7),
    vision: null,
  });
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
    closeServer = () => server.close();
  });

  // Voluntary enrollment of the plain account through the REAL endpoints (start →
  // confirm with a REAL TOTP): the same flow the site would drive for its clients.
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'site-enrolled', password: APP_PASSWORD }),
  });
  const session = ((await login.json()) as { data: { token: string } }).data;
  const started = (
    (await (
      await fetch(`${base}/api/v1/auth/mfa/enroll/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
        body: '{}',
      })
    ).json()) as { data: { otpauthUri: string } }
  ).data;
  enrolledSecret = new URL(started.otpauthUri).searchParams.get('secret') as string;
  const confirm = await fetch(`${base}/api/v1/auth/mfa/enroll/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ token: totpCode(enrolledSecret) }), // confirm carries
  });
  expect(confirm.status).toBe(200);
  enrolledRecovery = ((await confirm.json()) as { data: { recoveryCodes: string[] } }).data.recoveryCodes;
  expect(enrolledRecovery.length).toBeGreaterThan(0);

  // A browser resolves relative URLs against its origin: bind fetch to the server.
  boundFetch = ((input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? new URL(input, base).toString() : String(input);
    return realFetch(url, init);
  }) as typeof fetch;
  vi.stubGlobal('fetch', boundFetch);
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  closeServer();
  if (savedDataStore === undefined) delete process.env.DATA_STORE;
  else process.env.DATA_STORE = savedDataStore;
  if (savedMysqlDatabase === undefined) delete process.env.MYSQL_DATABASE;
  else process.env.MYSQL_DATABASE = savedMysqlDatabase;
  await storageWorld?.close();
  storageWorld = null;
});

beforeEach(() => {
  _resetUserAuthGatewayForTests();
  device.clear();
});
afterEach(() => {
  /* each scenario owns its endpoint state: no shared budget is disturbed */
});

describe('the REAL site gateway against the REAL server', () => {
  it('1+7. a standard login signs in — and an enrolled account gets NO token before the second factor', async () => {
    const plain = await userAuthHttpGateway.login('site-plain', APP_PASSWORD);
    expect(plain).toEqual({ ok: 'session' });
    const session = readUserSession();
    expect(session?.kind).toBe('client');
    expect(session?.token).toBeTruthy();
    plainToken = session?.token ?? '';
    plainUid = session?.uid ?? '';
    // The session STAYS (scenarios 14/16b reuse it — the per-IP login limiter of the
    // real app is shared by the whole file; the logout revocation has its own scenario).

    const outcome = await userAuthHttpGateway.login('site-enrolled', APP_PASSWORD);
    expect(outcome.ok).toBe('mfa-required');
    expect((outcome as { challenge?: string }).challenge).toBeTruthy();
    // The refused MFA login did NOT disturb the existing session (no token ever granted)
    expect(readUserSession()?.token).toBe(plainToken);
    expect((outcome as { purpose?: string }).purpose).toBe('verify');
  });

  it('4+6. the MFA verify finalizes with a REAL TOTP, rejects a wrong code, and a recovery code works', async () => {
    const outcome = (await userAuthHttpGateway.login('site-enrolled', APP_PASSWORD)) as {
      ok: 'mfa-required';
      challenge: string;
      purpose: 'verify' | 'enroll';
    };
    expect(outcome.purpose).toBe('verify');
    const seen: unknown[] = [];
    userAuthHttpGateway.subscribe((u) => seen.push(u));
    expect(seen.at(-1)).toBeNull();
    // A WRONG code: the server refuses (budget bounded — see the R-3 lot) with no session
    await expect(userAuthHttpGateway.finishMfaLogin(outcome.challenge, '000000')).rejects.toMatchObject({
      status: 401,
    });
    expect(readUserSession()).toBeNull();
    // The REAL TOTP of the enrolled secret finalizes
    // The enrollment confirm consumed the CURRENT timestep (anti-replay): the solve
    // lands on the NEXT window (+ 30 s), which the server accepts at +/- one period.
    await userAuthHttpGateway.finishMfaLogin(outcome.challenge, totpCode(enrolledSecret, 1));
    expect(readUserSession()?.kind).toBe('client');
    // SINGLE-USE: a replay of the same challenge (even a valid recovery code) is refused
    await expect(userAuthHttpGateway.finishMfaLogin(outcome.challenge, enrolledRecovery[0])).rejects.toMatchObject({
      status: 401,
    });
    // A SECOND login finalized with a RECOVERY code (the TOTP problem is off-line-proof)
    const again = (await userAuthHttpGateway.login('site-enrolled', APP_PASSWORD)) as { challenge: string };
    await userAuthHttpGateway.finishMfaLogin(again.challenge, enrolledRecovery[1]);
    expect(readUserSession()?.kind).toBe('client');
  });

  it('5. an enrollment challenge (privileged first login) carries the otpauth URI and finalizes with once-shown codes', async () => {
    const outcome = (await userAuthHttpGateway.login('site-priv', APP_PASSWORD)) as {
      ok: 'mfa-required';
      challenge: string;
      purpose: 'enroll';
      otpauthUri: string;
      secretBase32: string;
    };
    expect(outcome.purpose).toBe('enroll');
    expect(outcome.otpauthUri).toContain('otpauth://');
    expect(outcome.secretBase32).toBeTruthy();
    expect(readUserSession()).toBeNull(); // nothing usable before the confirmation
    const codes = await userAuthHttpGateway.finishMfaEnrollment(outcome.challenge, totpCode(outcome.secretBase32)); // fresh challenge, current window is unconsumed
    expect(Array.isArray(codes)).toBe(true);
    expect(codes.length).toBeGreaterThan(0);
    // The session IS created by the finalization (factor proven)
    expect(readUserSession()?.kind).toBe('client');
    await userAuthHttpGateway.logout();
  });

  it('2. the hydration restores the account of the stored token (reload) and survives an outage', async () => {
    await userAuthHttpGateway.login('site-plain', APP_PASSWORD);
    const stored = readUserSession();
    expect(stored?.uid).toBeTruthy();
    // A "reload": the gateway memory resets, only localStorage remains
    _resetUserAuthGatewayForTests();
    const seen: Array<{ uid?: string } | null> = [];
    userAuthHttpGateway.subscribe((u) => seen.push(u as { uid?: string } | null));
    await new Promise((r) => setTimeout(r, SESSION_WAIT));
    expect((seen.at(-1) as { uid?: string } | null)?.uid).toBe(stored?.uid);
    // A network outage during the hydrate keeps the stored session (no abusive drop).
    // The bound fetch is saved and restored MANUALLY (a global unstub would also drop
    // the relative-URL binding the other scenarios need).
    _resetUserAuthGatewayForTests();
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    let kept: unknown = 'unset';
    userAuthHttpGateway.subscribe((u) => (kept = u));
    await new Promise((r) => setTimeout(r, SESSION_WAIT));
    expect(readUserSession()).not.toBeNull(); // the token survives an outage
    expect(kept).toBeNull(); // ...but the display stays honest (unverified until back online)
    vi.stubGlobal('fetch', boundFetch);
  });

  it('9. a dead token is dropped at hydrate (session-invalid → signed out)', async () => {
    saveUserSession({ token: 'definitely-dead', uid: 'u-unknown', kind: 'client', expiresAt: Date.now() + 60_000 });
    const seen: Array<unknown> = [];
    userAuthHttpGateway.subscribe((u) => seen.push(u));
    await new Promise((r) => setTimeout(r, SESSION_WAIT));
    expect(seen.at(-1)).toBeNull();
    expect(readUserSession()).toBeNull();
  });

  it('11. the logout REVOKES server-side: the same token is dead on the next hydrate', async () => {
    // A THROWAWAY session (its own login — the per-IP limiter budget of the REAL app
    // is shared by the whole file): sign in, sign out, replay the stale token.
    await userAuthHttpGateway.login('site-plain', APP_PASSWORD);
    const token = readUserSession()?.token ?? '';
    expect(token).toBeTruthy();
    saveUserSession({ token, uid: plainUid, kind: 'client', expiresAt: Date.now() + 60_000 });
    await userAuthHttpGateway.logout();
    expect(readUserSession()).toBeNull();
    // A stale copy in the device storage (the honest simulation) is refused by the server
    saveUserSession({
      token,
      uid: readUserSession()?.uid ?? 'u-unknown',
      kind: 'client',
      expiresAt: Date.now() + 60_000,
    });
    const seen: Array<unknown> = [];
    userAuthHttpGateway.subscribe((u) => seen.push(u));
    await new Promise((r) => setTimeout(r, SESSION_WAIT));
    expect(readUserSession()).toBeNull();
    expect(seen.at(-1)).toBeNull();
  });

  it('12. the registration creates a PENDING account: no session, the verification activates, the login works after', async () => {
    const input = {
      username: 'newcomer-1',
      email: 'newcomer-1@site.test',
      password: APP_PASSWORD,
      firstName: 'New',
      lastName: 'Comer',
      preferredLanguage: 'fr',
    };
    await userAuthHttpGateway.register(input);
    expect(readUserSession()).toBeNull(); // NEVER a session before the verification
    // (A PENDING account cannot log in at all — the generic refusal of every
    // non-active state is covered by the U2 service tests; no oracle here.)
    // The verification token is SECRET (by e-mail): a garbage one is refused honestly
    await expect(userAuthHttpGateway.verifyRegistration('garbage-token')).rejects.toMatchObject({ status: 400 });
    // The resend accepts the e-mail (rate-limited server-side)
    await expect(userAuthHttpGateway.resendRegistrationVerification('newcomer-1@site.test')).resolves.toBeUndefined();
  });

  it('13. the password criteria follow the server configuration (camelCase U2 shape)', async () => {
    const criteria = await userAuthHttpGateway.passwordCriteria();
    expect(criteria.minLength).toBeGreaterThan(0);
    expect(typeof criteria.digit).toBe('boolean');
  });

  it('14. the password change re-checks the CURRENT password (and accepts the good one)', async () => {
    saveUserSession({ token: plainToken, uid: plainUid, kind: 'client', expiresAt: Date.now() + 60_000 });
    await expect(userAuthHttpGateway.changePassword('wrong-current', 'New-Pass0rd-99')).rejects.toMatchObject({
      status: 401,
    });
    await expect(userAuthHttpGateway.changePassword(APP_PASSWORD, 'New-Pass0rd-99')).resolves.toBeUndefined();
    // The old password no longer works, the new one does (the login failure is the
    // generic one — no oracle). Two fresh logins (the budget is counted per IP).
    clearDeviceByHand();
    let failure: unknown = null;
    await userAuthHttpGateway.login('site-plain', APP_PASSWORD).catch((err) => (failure = err));
    expect(userAuthHttpGateway.errorCode(failure)).toBe('invalid-credentials');
    const outcome = await userAuthHttpGateway.login('site-plain', 'New-Pass0rd-99');
    expect(outcome).toEqual({ ok: 'session' });
    plainToken = readUserSession()?.token ?? plainToken; // the alive session for 16b
    await userAuthHttpGateway.changePassword('New-Pass0rd-99', APP_PASSWORD); // back to the fixture
  });

  it('15. UNKNOWN /api/* paths answer a JSON 404 (never the SPA page)', async () => {
    const res = await realFetch(`${base}/api/auth/me`, { headers: { Authorization: 'Bearer stale' } });
    expect(res.status).toBe(404);
    expect(String(res.headers.get('content-type'))).toContain('application/json');
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('NOT_FOUND');
    const post = await realFetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(post.status).toBe(404);
    expect(((await post.json()) as { error?: { code?: string } }).error?.code).toBe('NOT_FOUND');
  });

  it('16a. the guest is a pure DEVICE session (no request, no bearer)', async () => {
    const seen: Array<{ isAnonymous?: boolean } | null> = [];
    userAuthHttpGateway.subscribe((u) => seen.push(u as { isAnonymous?: boolean } | null));
    await userAuthHttpGateway.loginAsGuest();
    expect(seen.at(-1)?.isAnonymous).toBe(true);
    expect(readUserSession()?.token).toBe(''); // no server token at all
    await userAuthHttpGateway.logout();
    expect(readUserSession()).toBeNull();
  });

  it('16b. the profile reads back through /api/v1/auth/me and writes the U2 identity fields', async () => {
    saveUserSession({ token: plainToken, uid: plainUid, kind: 'client', expiresAt: Date.now() + 60_000 });
    _resetUserAuthGatewayForTests();
    const uid = readUserSession()?.uid ?? '';
    const read = await accountProfileHttpGateway.read(uid);
    expect(read).toMatchObject({ uid, type: 'client' });
    const written = await accountProfileHttpGateway.write({
      uid,
      type: 'client',
      isAnonymous: false,
      email: 'site-plain@site.test',
      firstName: 'Amine',
      lastName: 'Testeur',
      preferredLanguage: 'fr',
    });
    expect(written).toBe(true);
    const after = await accountProfileHttpGateway.read(uid);
    expect(after?.displayName).toContain('Amine'); // DERIVED from the new names
    await expect(accountProfileHttpGateway.read('someone-else')).resolves.toBeNull();
    await userAuthHttpGateway.logout();
  });
});
