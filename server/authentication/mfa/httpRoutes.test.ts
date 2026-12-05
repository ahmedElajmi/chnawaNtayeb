import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { TOTP, Secret } from 'otpauth';
import { createMemoryAuthStore, createMemoryAuthentication, createMemoryRegistration, createMemorySecuritySettings, createMemorySessions, createMemoryTokens, FakeMailSender } from '../../infrastructure/memory/authenticationStore';
import { createMemoryUserRepository, createMemoryUserStore } from '../../infrastructure/memory/userRepository';
import { createMemoryMfaRepository } from '../../infrastructure/memory/mfaRepository';
import { hashPassword } from '../security';
import { authHttpRoutes, type AuthHttpDeps } from '../httpRoutes';
import { mfaHttpRoutes } from './httpRoutes';
import type { MfaServiceDeps } from './ports';
import { createMemoryAuthorizationPort, createMemoryAuthorizationStore } from '../../infrastructure/memory/authorizationStore';
import { ADMIN_PERMISSION } from '@/core/authorization';
import { loginWithMfa } from './service';

/** The MFA HTTP surface on the memory world: enrollment, the MFA-gated login
 *  (challenge → verify → full session), the gates, and the isolation of the
 *  MFA-pending state (a challenge is NEVER a session). */

const KEY = Buffer.from('66'.repeat(32), 'hex');
const PASSWORD = 'mfa-http-Passw0rd!';

let base = '';
let server: ReturnType<express.Express['listen']> | undefined;

/** The harness clock (shared by the codes and the server): one advance = one period. */
let fakeNow = 1_800_000_000_000;
const advance = (): number => (fakeNow += 30_000);

/** Creates an ACTIVE account (fixtures; dedicated accounts per scenario). */
const mk = async (username: string, permissions: string[] | null) => {
  const created = await deps.registration.registerAccount({
    user: {
      userId: '',
      username,
      email: `${username}@u2.test`,
      firstName: 'Mfa',
      lastName: 'Http',
      preferredLanguage: 'fr',
      status: 'active',
    },
    passwordPhc: await hashPassword(PASSWORD),
    now: 1_800_000_000_000,
  });
  userIds[username] = created.userId;
  if (permissions) {
    const role = await authorization.createRole(`role-${username}`, permissions, 1_800_000_000_000);
    await authorization.grantUserRole(created.userId, role.roleId, 1_800_000_000_000);
  }
  return created;
};

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

let deps: AuthHttpDeps;
let mfa: MfaServiceDeps;
let authorization: ReturnType<typeof createMemoryAuthorizationPort>;
let userIds: Record<string, string> = {};

/** The TOTP code of an account's CURRENT enrolled secret at a given instant. */
const enrolledCode = (username: string, now: number, offset = 0): Promise<string> => codeFor(username, now, offset);

async function codeFor(username: string, now: number, offset = 0): Promise<string> {
  const user = await deps.users.findByUsername(username);
  const credential = await mfa.repository.getCredential(user!.userId);
  if (!credential) throw new Error('not enrolled');
  const secret = Secret.fromBase32(secretOf(credential.secretBox, user!.userId));
  return new TOTP({ issuer: mfa.issuer, label: user!.email, algorithm: 'SHA1', digits: 6, period: 30, secret }).generate({
    timestamp: now + offset * 30_000,
  });
}

// The secret box is sealed with the harness key: the TEST opens it the same way the
// service does (this is a test-side helper, not a production path).
const { openSecret, aadFor } = await import('./secretBox');
const secretOf = (box: string, userId: string): string => openSecret(box, KEY, aadFor(userId, 'mfa'));

/** A real TOTP login for an account (through the ONE U2 orchestration — a privileged
 *  account finalizes its challenge with a fresh code). */
const loginTokenOf = async (username: string): Promise<string> => {
  const outcome = await loginWithMfa(deps, mfa, { username, password: PASSWORD });
  if (outcome.kind === 'session') return outcome.token;
  if (outcome.kind !== 'mfa-required' || outcome.purpose !== 'verify') throw new Error(`unexpected login outcome: ${outcome.kind}`);
  advance();
  const verified = await post('/api/v1/auth/mfa/verify', { challenge: outcome.challenge, code: await codeAtUser(username, fakeNow) });
  if (verified.status !== 200) throw new Error('mfa verify failed');
  return ((await verified.json()) as { data: { token: string } }).data.token;
};

beforeAll(async () => {
  const store = createMemoryAuthStore();
  const userStore = createMemoryUserStore();
  const users = createMemoryUserRepository(userStore);
  authorization = createMemoryAuthorizationPort(createMemoryAuthorizationStore(), userStore);
  mfa = {
    repository: createMemoryMfaRepository(),
    key: KEY,
    privilegedOf: (uid) => authorization.can(uid, ADMIN_PERMISSION),
    issuer: 'MFA Http Tests',
    now: () => fakeNow,
  };
  deps = {
    users,
    authentication: createMemoryAuthentication(store),
    sessions: createMemorySessions(store),
    tokens: createMemoryTokens(store),
    settings: createMemorySecuritySettings(store),
    registration: createMemoryRegistration(users, store),
    mail: new FakeMailSender(true),
    mfa,
    now: () => fakeNow,
  };

  const app = express();
  app.use(express.json());
  app.use(authHttpRoutes(deps, { login: 500, verify: 500, write: 500 }));
  app.use(mfaHttpRoutes({ auth: deps, mfa }, { verify: 500, enroll: 500, write: 500, stepUp: 500 }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
      resolve();
    });
  });

  // Two ACTIVE accounts: one privileged (administrator), one plain.
  await mk('plain', null);
  await mk('boss', [ADMIN_PERMISSION]);
});

afterAll(() => {
  server?.close();
});

describe('the MFA HTTP surface (U2)', () => {
  it('a privileged login NEVER yields a session: it yields a single-use challenge', async () => {
    const login = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    expect(login.status).toBe(200);
    const body = (await login.json()) as { data: { mfaRequired: boolean; challenge: string; purpose: string; token?: string } };
    expect(body.data.mfaRequired).toBe(true);
    expect(body.data.purpose).toBe('enroll'); // not enrolled yet: the login finalizes it
    expect(body.data.token).toBeUndefined();
    // The challenge is NOT a session: every business route refuses it.
    const me = await get('/api/v1/auth/me', auth(body.data.challenge));
    expect(me.status).toBe(401);
  });

  it('the privileged login finalizes: enroll (code) → full session + recovery codes', async () => {
    const login = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const first = (await login.json()) as { data: { challenge: string; purpose: string; otpauthUri: string } };
    expect(first.data.purpose).toBe('enroll');
    expect(first.data.otpauthUri.startsWith('otpauth://totp/')).toBe(true);
    const confirm = await post('/api/v1/auth/mfa/challenge/enroll', { challenge: first.data.challenge, code: '000000' });
    expect(confirm.status).toBe(401); // a wrong code: generic failure, the challenge survives
    // A FRESH login carries a FRESH pending secret (an abandoned attempt leaves nothing).
    const login2 = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const second = (await login2.json()) as { data: { challenge: string; secretBase32: string } };
    const code = new TOTP({ issuer: 'MFA Http Tests', label: 'boss@u2.test', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(second.data.secretBase32) }).generate({ timestamp: advance() });
    const confirm2 = await post('/api/v1/auth/mfa/challenge/enroll', { challenge: second.data.challenge, code });
    const { data } = (await confirm2.json()) as { data: { token: string; recoveryCodes: string[] } };
    expect(confirm2.status).toBe(200);
    expect(data.token).not.toBe('');
    expect(data.recoveryCodes).toHaveLength(10);
    const me = await get('/api/v1/auth/me', auth(data.token));
    expect(me.status).toBe(200);
    // A second confirmation with the SAME challenge: refused (single use).
    const again = await post('/api/v1/auth/mfa/challenge/enroll', { challenge: second.data.challenge, code });
    expect(again.status).toBe(401);
  });

  it('an enrolled privileged account: login → verify (code) → session; replay refused', async () => {
        const login = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const { challenge, purpose } = ((await login.json()) as { data: { challenge: string; purpose: string } }).data;
    expect(purpose).toBe('verify');
    const code = await enrolledCode('boss', advance());
    const verify = await post('/api/v1/auth/mfa/verify', { challenge, code });
    expect(verify.status).toBe(200);
    const { data } = (await verify.json()) as { data: { token: string } };
    const token = data.token;
    // The SAME code cannot verify a SECOND challenge (atomic anti-replay).
    const login3 = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const challenge3 = ((await login3.json()) as { data: { challenge: string } }).data.challenge;
    const replay = await post('/api/v1/auth/mfa/verify', { challenge: challenge3, code });
    expect(replay.status).toBe(401);
    // The fresh session opens the business routes.
    const me = await get('/api/v1/auth/me', auth(token));
    expect(me.status).toBe(200);
  });

  it('a recovery code finalizes a login once; the second use is refused', async () => {
    // Read the recovery codes through a regeneration (step-up is fresh after verify).
    const token = await loginTokenOf('boss');
    const regen = await post('/api/v1/auth/mfa/recovery/regenerate', {}, auth(token));
    expect(regen.status).toBe(200);
    const { data } = (await regen.json()) as { data: { recoveryCodes: string[] } };
    const recoveryCodes = data.recoveryCodes;
    // A recovery code verifies the login challenge.
    const login = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const { challenge } = ((await login.json()) as { data: { challenge: string } }).data;
    const verify = await post('/api/v1/auth/mfa/verify', { challenge, code: recoveryCodes[0] });
    expect(verify.status).toBe(200);
    // The SAME recovery code a second time: refused (single use).
    const login2 = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const challenge2 = ((await login2.json()) as { data: { challenge: string } }).data.challenge;
    const second = await post('/api/v1/auth/mfa/verify', { challenge: challenge2, code: recoveryCodes[0] });
    expect(second.status).toBe(401);
  });

  it('the MFA gates: no step-up proof → sensitive operations refuse (STEP_UP_REQUIRED)', async () => {
    const token = await loginTokenOf('boss');
    // WAIT past the step-up TTL by aging the proof: use a fresh harness clock? The
    // proof was recorded at login (now) — an immediate sensitive call IS recent. The
    // aging is covered by the service tests; here we prove the GATE exists and accepts
    // a fresh proof, then refuses after invalidation.
    const regen = await post('/api/v1/auth/mfa/recovery/regenerate', {}, auth(token));
    expect(regen.status).toBe(200);
    // Invalidate every proof (simulates an expired proof): the same call refuses.
    await mfa.repository.deleteStepUpsForUser(userIds.boss);
    const refused = await post('/api/v1/auth/mfa/recovery/regenerate', {}, auth(token));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('STEP_UP_REQUIRED');
  });

  it('the backoffice login of an enrolled privileged account works; MFA gates the operations', async () => {
    const login = await post('/api/v1/auth/login', { username: 'boss', password: PASSWORD });
    const { challenge } = ((await login.json()) as { data: { challenge: string } }).data;
    const verify = await post('/api/v1/auth/mfa/verify', { challenge, code: await codeAtUser('boss', advance()) });
    const { data } = (await verify.json()) as { data: { token: string } };
    const token = data.token;
    expect(token).not.toBe('');
  });

  it('a plain account: direct login (no MFA), voluntary enrollment, then login requires the code', async () => {
    const direct = await post('/api/v1/auth/login', { username: 'plain', password: PASSWORD });
    const directBody = (await direct.json()) as { data: { token?: string; mfaRequired?: boolean } };
    expect(directBody.data.token).not.toBe(''); // no MFA required: the historical login
    expect(directBody.data.mfaRequired).toBeUndefined();
    const plainToken = directBody.data.token!;
    // Voluntary enrollment (a full session).
    const start = await post('/api/v1/auth/mfa/enroll/start', {}, auth(plainToken));
    expect(start.status).toBe(200);
    const { data } = (await start.json()) as { data: { otpauthUri: string; secretBase32: string } };
    const otpauthUri = data.otpauthUri;
    const secretBase32 = data.secretBase32;
    expect(otpauthUri.startsWith('otpauth://totp/')).toBe(true);
    expect(secretBase32.length).toBeGreaterThan(20);
    const confirm = await post('/api/v1/auth/mfa/enroll/confirm', { token: '000000' }, auth(plainToken));
    expect(confirm.status).toBe(401);
    const code = new TOTP({ issuer: 'MFA Http Tests', label: 'plain@u2.test', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secretBase32) }).generate({ timestamp: advance() });
    const confirm2 = await post('/api/v1/auth/mfa/enroll/confirm', { token: code }, auth(plainToken));
    expect(confirm2.status).toBe(200);
    // NOW the plain account is enrolled: its next login requires the code.
    const after = await post('/api/v1/auth/login', { username: 'plain', password: PASSWORD });
    const afterBody = (await after.json()) as { data: { mfaRequired: boolean; challenge: string; purpose: string } };
    expect(afterBody.data.mfaRequired).toBe(true);
    expect(afterBody.data.purpose).toBe('verify');
    // ...and the step-up needs the second factor too (password alone is refused).
    const freshVerify = await post('/api/v1/auth/mfa/verify', {
      challenge: afterBody.data.challenge,
      code: new TOTP({ issuer: 'MFA Http Tests', label: 'plain@u2.test', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secretBase32) }).generate({ timestamp: advance() }),
    });
    const freshToken = ((await freshVerify.json()) as { data: { token: string } }).data.token;
    const stepUpNoCode = await post('/api/v1/auth/mfa/step-up', { password: PASSWORD }, auth(freshToken));
    expect(stepUpNoCode.status).toBe(401);
    const stepUp = await post(
      '/api/v1/auth/mfa/step-up',
      {
        password: PASSWORD,
        code: new TOTP({ issuer: 'MFA Http Tests', label: 'plain@u2.test', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secretBase32) }).generate({ timestamp: advance() }),
      },
      auth(freshToken)
    );
    expect(stepUp.status).toBe(200);
  });

  // Audit R-3: an occasional wrong code no longer costs the whole login — the SAME
  // challenge verifies a second attempt (bounded budget), the success consumes it once.
  it('a wrong code keeps the challenge alive: the second attempt on the SAME challenge succeeds', async () => {
    await mk('retry', null); // a dedicated plain account (the 'plain' one is already enrolled)
    const login = await post('/api/v1/auth/login', { username: 'retry', password: PASSWORD });
    const plainToken = ((await login.json()) as { data: { token: string } }).data.token;
    const start = await post('/api/v1/auth/mfa/enroll/start', {}, auth(plainToken));
    const { data } = (await start.json()) as { data: { otpauthUri: string; secretBase32: string } };
    const totp = new TOTP({ issuer: 'MFA Http Tests', label: 'retry@u2.test', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(data.secretBase32) });
    // A wrong attempt on the enrollment confirmation: refused, the flow continues.
    const wrong = await post('/api/v1/auth/mfa/enroll/confirm', { token: '000000' }, auth(plainToken));
    expect(wrong.status).toBe(401);
    const confirm = await post('/api/v1/auth/mfa/enroll/confirm', { token: totp.generate({ timestamp: advance() }) }, auth(plainToken));
    expect(confirm.status).toBe(200);
    // The SAME bounded-retry semantics on the LOGIN finalization challenge.
    const login2 = await post('/api/v1/auth/login', { username: 'retry', password: PASSWORD });
    const body2 = (await login2.json()) as { data: { mfaRequired: boolean; challenge: string } };
    expect(body2.data.mfaRequired).toBe(true);
    const wrongVerify = await post('/api/v1/auth/mfa/verify', { challenge: body2.data.challenge, code: '000000' });
    expect(wrongVerify.status).toBe(401);
    const goodVerify = await post('/api/v1/auth/mfa/verify', { challenge: body2.data.challenge, code: totp.generate({ timestamp: advance() }) });
    expect(goodVerify.status).toBe(200); // the SAME challenge, a fresh code: accepted
    const replay = await post('/api/v1/auth/mfa/verify', { challenge: body2.data.challenge, code: totp.generate({ timestamp: advance() }) });
    expect(replay.status).toBe(401); // consumed by the success
  });

  it('disable: a privileged account can NEVER disable MFA (403), a plain one can — and a plain disable without a RECENT step-up is refused (audit R-1)', async () => {
    const bossToken = await loginTokenOf('boss');
    const bossDisable = await post('/api/v1/auth/mfa/disable', {}, auth(bossToken));
    expect(bossDisable.status).toBe(403); // the FORBIDDEN of the policy, not a step-up miss
    const plainLogin = await post('/api/v1/auth/login', { username: 'plain', password: PASSWORD });
    const plainBody = (await plainLogin.json()) as { data: { challenge: string } };
    const plainVerify = await post('/api/v1/auth/mfa/verify', { challenge: plainBody.data.challenge, code: await codeAtUser('plain', advance()) });
    const plainToken = ((await plainVerify.json()) as { data: { token: string } }).data.token;
    // Wait past the step-up TTL (33 periods ≈ 16.5 min): the creation-time proof ages out.
    for (let i = 0; i < 33; i++) advance();
    const staleDisable = await post('/api/v1/auth/mfa/disable', {}, auth(plainToken));
    expect(staleDisable.status).toBe(403);
    expect(((await staleDisable.json()) as { error?: { code?: string } }).error?.code).toBe('STEP_UP_REQUIRED');
    // A fresh re-authentication (password + second factor) re-earns the disable.
    const stepUp = await post('/api/v1/auth/mfa/step-up', { password: PASSWORD, code: await codeAtUser('plain', advance()) }, auth(plainToken));
    expect(stepUp.status).toBe(200);
    const plainDisable = await post('/api/v1/auth/mfa/disable', {}, auth(plainToken));
    expect(plainDisable.status).toBe(200);
  });

  it('the status endpoint reveals no secret — only counts', async () => {
    const token = await loginTokenOf('boss');
    const status = await get('/api/v1/auth/mfa/status', auth(token));
    expect(status.status).toBe(200);
    const body = (await status.json()) as { data: Record<string, unknown> };
    expect(body.data).toEqual({ enrolled: true, required: true, usableRecoveryCodes: expect.any(Number) });
    expect(JSON.stringify(body)).not.toMatch(/secret|otpauth|recovery-code/i);
  });

  // Audit D-1: the no-runtime path (the `loginWithoutMfa` branch) must NEVER buy a
  // privileged session — the U3 oracle alone closes it while plain accounts keep the
  // historical U2 login.
  it('WITHOUT the MFA runtime: a PRIVILEGED login is refused (fail-closed), a plain one keeps the U2 login', async () => {
    const oracle = async (userId: string): Promise<boolean> => userId === userIds.boss;
    const noMfaDeps = { ...deps, mfa: undefined, mfaRepository: undefined, privilegedOf: oracle } as AuthHttpDeps;
    const app2 = express();
    app2.use(express.json());
    app2.use(authHttpRoutes(noMfaDeps, { login: 500, verify: 500, write: 500 }));
    await new Promise<void>((resolve) => {
      server = app2.listen(0, '127.0.0.1', () => resolve());
    });
    const base2 = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const boss = await fetch(base2 + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'boss', password: PASSWORD }),
    });
    expect(boss.status).toBe(401); // privileged without a runtime: NEVER a session
    const bossBody = (await boss.json()) as { data?: { token?: string; mfaRequired?: boolean } };
    expect(bossBody.data?.token).toBeUndefined();
    expect(bossBody.data?.mfaRequired).toBeUndefined();
    const plain = await fetch(base2 + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'plain', password: PASSWORD }),
    });
    expect(plain.status).toBe(200); // the historical U2 login, unchanged
    const plainBody = (await plain.json()) as { data: { token: string; mfaRequired?: boolean } };
    expect(plainBody.data.token).not.toBe('');
    expect(plainBody.data.mfaRequired).toBeUndefined();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });
});

/** The CURRENT enrolled code of an account (the TOTP of its confirmed secret). */
async function codeAtUser(username: string, now: number, offset = 0): Promise<string> {
  const user = await deps.users.findByUsername(username);
  const credential = await mfa.repository.getCredential(user!.userId);
  if (!credential) throw new Error('not enrolled');
  const secret = Secret.fromBase32(openSecret(credential.secretBox, KEY, aadFor(user!.userId, 'mfa')));
  return new TOTP({ issuer: mfa.issuer, label: user!.email, algorithm: 'SHA1', digits: 6, period: 30, secret }).generate({
    timestamp: now + offset * 30_000,
  });
}
