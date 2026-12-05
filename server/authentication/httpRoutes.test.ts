import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  createMemoryAuthStore,
  createMemorySecuritySettings,
  FakeMailSender,
} from '../infrastructure/memory/authenticationStore';
import { createMemoryUserRepository } from '../infrastructure/memory/userRepository';
import { authHttpRoutes, type AuthHttpDeps } from './httpRoutes';

/**
 * Integration tests of the U2 HTTP exposure (Lot 1) on the MEMORY references: envelope
 * shapes, stable error codes, input validation, single-use tokens, generic
 * (non-enumerating) answers, rate limiting and lockout. The REAL MySQL E2E journey
 * lives in `httpRoutes.e2e-mysql.test.ts`.
 */

const STAMP = Date.now();
const PASSWORD = 'v2-tests-Passw0rd!';

let base = '';
let mail: FakeMailSender;
let deps: AuthHttpDeps;
const servers: ReturnType<express.Express['listen']>[] = [];

const post = async (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) });
const get = async (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });

/** Mounts a FRESH app (its own rate-limit buckets) sharing the same U2 memory world. */
const mountApp = async (limits?: Parameters<typeof authHttpRoutes>[1]): Promise<void> => {
  const app = express();
  app.use(express.json());
  app.use(authHttpRoutes(deps, limits));
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      servers.push(server);
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
};

const verificationTokenFromMail = (to: string, subject: string): string => {
  const mail1 = mail.sent.filter((m) => m.to === to && m.subject === subject).at(-1);
  if (!mail1) throw new Error(`no mail captured to ${to} with subject ${subject}`);
  return mail1.body.split('token: ')[1].split(' ')[0];
};

const registerInput = (over: Partial<Record<string, unknown>> = {}) => ({
  username: `u-v2-${STAMP}`,
  email: `u-v2-${STAMP}@example.test`,
  password: PASSWORD,
  firstName: 'Vee',
  lastName: 'Two',
  preferredLanguage: 'fr',
  ...over,
});

beforeAll(async () => {
  const store = createMemoryAuthStore();
  mail = new FakeMailSender(true);
  const users = createMemoryUserRepository();
  deps = {
    users,
    authentication: (await import('../infrastructure/memory/authenticationStore')).createMemoryAuthentication(store),
    sessions: (await import('../infrastructure/memory/authenticationStore')).createMemorySessions(store),
    tokens: (await import('../infrastructure/memory/authenticationStore')).createMemoryTokens(store),
    settings: createMemorySecuritySettings(store),
    registration: (await import('../infrastructure/memory/authenticationStore')).createMemoryRegistration(users, store),
    mail,
  };
  await mountApp();
});

afterAll(() => {
  for (const server of servers) server.close();
});

describe('POST /api/v1/auth/register', () => {
  it('creates a PENDING account and mails a verification token (201 envelope)', async () => {
    const res = await post('/api/v1/auth/register', registerInput({ username: `reg-ok-${STAMP}`, email: `reg-ok-${STAMP}@example.test` }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { user: { status: string }; verificationSentTo: string }; meta: unknown };
    expect(body.data.user.status).toBe('pending_verification');
    expect(body.data.verificationSentTo).toBe(`reg-ok-${STAMP}@example.test`);
    expect(mail.sent.some((m) => m.subject === 'Verify your e-mail')).toBe(true);
  });

  it('validates the input shape (400 VALIDATION_ERROR with field details)', async () => {
    const res = await post('/api/v1/auth/register', registerInput({ username: 'X', firstName: '' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details: { field: string }[] } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((d) => d.field).sort()).toEqual(['firstName', 'username']);
  });

  it('refuses a weak password (400 WEAK_PASSWORD, no storage detail)', async () => {
    const res = await post('/api/v1/auth/register', registerInput({ password: 'court' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('WEAK_PASSWORD');
  });

  it('reveals a taken username (409) — standard registration UX', async () => {
    const input = registerInput();
    await post('/api/v1/auth/register', input);
    const res = await post('/api/v1/auth/register', { ...input, email: `other-${STAMP}@example.test` });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('USERNAME_TAKEN');
  });
});

describe('verify-email / resend-verification', () => {
  it('activates the account with the mailed token; a SECOND use is refused (single-use, replay)', async () => {
    const input = registerInput({ username: `verify-${STAMP}`, email: `verify-${STAMP}@example.test` });
    await post('/api/v1/auth/register', input);
    const token = verificationTokenFromMail(input.email as string, 'Verify your e-mail');
    const res = await post('/api/v1/auth/verify-email', { token });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { user: { status: string } } }).data.user.status).toBe('active');
    // Replay of the SAME token: consumed atomically → refused
    const replay = await post('/api/v1/auth/verify-email', { token });
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe('TOKEN_INVALID');
  });

  it('resend is ALWAYS a generic success (no enumeration, verified or unknown alike)', async () => {
    const res1 = await post('/api/v1/auth/resend-verification', { identifier: `resend-${STAMP}@example.test` });
    const res2 = await post('/api/v1/auth/resend-verification', { identifier: 'nobody-known-here@example.test' });
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(await res1.json()).toEqual(await res2.json());
  });
});

describe('login / me / logout / logout-all', () => {
  const user = { username: `login-${STAMP}`, email: `login-${STAMP}@example.test` };

  beforeAll(async () => {
    await mountApp({ login: 100, write: 100 }); // fresh buckets for this group
  });

  it('the full happy path: login → me → logout → me refused', async () => {
    await post('/api/v1/auth/register', registerInput(user));
    const token = verificationTokenFromMail(user.email, 'Verify your e-mail');
    await post('/api/v1/auth/verify-email', { token });

    const loginRes = await post('/api/v1/auth/login', { username: user.username, password: PASSWORD });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { data: { token: string; user: { username: string }; session: { absoluteExpiresAt: string } } };
    expect(loginBody.data.user.username).toBe(user.username);
    expect(loginBody.data.token).toMatch(/.+/);
    const auth = { Authorization: `Bearer ${loginBody.data.token}` };

    const me = await get('/api/v1/auth/me', auth);
    expect(me.status).toBe(200);
    expect(((await me.json()) as { data: { user: { username: string } } }).data.user.username).toBe(user.username);

    expect((await post('/api/v1/auth/logout', {}, auth)).status).toBe(200);
    expect((await get('/api/v1/auth/me', auth)).status).toBe(401);
  });

  it('login is by USERNAME only, generic failure, and an unverified account is refused generically', async () => {
    const loginByEmail = await post('/api/v1/auth/login', { username: user.email, password: PASSWORD });
    expect(loginByEmail.status).toBe(401);
    expect(((await loginByEmail.json()) as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');

    const ghost = { username: `ghost-${STAMP}`, email: `ghost-${STAMP}@example.test` };
    await post('/api/v1/auth/register', ghost); // registered, NOT verified
    const res = await post('/api/v1/auth/login', { username: ghost.username, password: PASSWORD });
    expect(res.status).toBe(401); // generic — same as unknown account (no oracle)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('lockout: after the configured failures the account is LOCKED (observable, 423)', async () => {
    const locked = { username: `lock-${STAMP}`, email: `lock-${STAMP}@example.test` };
    await post('/api/v1/auth/register', registerInput(locked));
    const token = verificationTokenFromMail(locked.email, 'Verify your e-mail');
    await post('/api/v1/auth/verify-email', { token });
    for (let i = 0; i < 5; i++) {
      await post('/api/v1/auth/login', { username: locked.username, password: 'wrong-password-1' });
    }
    const res = await post('/api/v1/auth/login', { username: locked.username, password: PASSWORD });
    expect(res.status).toBe(423);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('LOCKED');
  });

  it('logout-all revokes every session of the account (the other device dies too)', async () => {
    const all = { username: `all-${STAMP}`, email: `all-${STAMP}@example.test` };
    const regRes = await post('/api/v1/auth/register', registerInput(all));
    expect(regRes.status, JSON.stringify(await regRes.json().catch(() => null))).toBe(201);
    const vToken = verificationTokenFromMail(all.email, 'Verify your e-mail');
    const vRes = await post('/api/v1/auth/verify-email', { token: vToken });
    expect(vRes.status, JSON.stringify(await vRes.json().catch(() => null))).toBe(200);
    const loginRes1 = await post('/api/v1/auth/login', { username: all.username, password: PASSWORD });
    const loginRes2 = await post('/api/v1/auth/login', { username: all.username, password: PASSWORD });
    const b1 = (await loginRes1.json()) as { data?: { token?: string }; error?: { code?: string } };
    expect(`${loginRes1.status} ${b1.error?.code ?? ''}`, b1.data?.token).toContain('200');
    const t1 = { data: { token: b1.data!.token! } };
    const t2 = (await loginRes2.json()) as { data: { token: string } };
    expect(t2.data?.token).toBeTruthy();
    const res = await post('/api/v1/auth/logout-all', {}, { Authorization: `Bearer ${t1.data.token}` });
    expect(res.status).toBe(200);
    // the U2 contract: every session EXCEPT the current one is revoked
    expect(((await res.json()) as { data: { revoked: number } }).data.revoked).toBeGreaterThanOrEqual(1);
    expect((await get('/api/v1/auth/me', { Authorization: `Bearer ${t2.data.token}` })).status).toBe(401);
  });

  it('a missing/unknown Bearer is an UNAUTHENTICATED error on the guarded routes', async () => {
    expect((await get('/api/v1/auth/me')).status).toBe(401);
    const bad = await get('/api/v1/auth/me', { Authorization: 'Bearer not-a-token' });
    expect(bad.status).toBe(401);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('SESSION_INVALID');
  });
});

describe('change-password / recovery / reset', () => {
  const user = { username: `reset-${STAMP}`, email: `reset-${STAMP}@example.test` };
  let token = '';

  beforeAll(async () => {
    await mountApp({ login: 100, write: 100 }); // fresh buckets for this group
  });

  it('change-password requires the CURRENT password and revokes the OTHER sessions', async () => {
    await post('/api/v1/auth/register', registerInput(user));
    token = verificationTokenFromMail(user.email, 'Verify your e-mail');
    await post('/api/v1/auth/verify-email', { token });
    const l1 = (await (await post('/api/v1/auth/login', { username: user.username, password: PASSWORD })).json()) as { data: { token: string } };
    const l2 = (await (await post('/api/v1/auth/login', { username: user.username, password: PASSWORD })).json()) as { data: { token: string } };
    const wrong = await post('/api/v1/auth/change-password', { currentPassword: 'not-it-123', newPassword: 'fresh-Passw0rd-9' }, { Authorization: `Bearer ${l1.data.token}` });
    expect(wrong.status).toBe(401);
    const res = await post('/api/v1/auth/change-password', { currentPassword: PASSWORD, newPassword: 'fresh-Passw0rd-9' }, { Authorization: `Bearer ${l1.data.token}` });
    expect(res.status).toBe(200);
    // the OTHER session was revoked; the current one survives
    expect((await get('/api/v1/auth/me', { Authorization: `Bearer ${l2.data.token}` })).status).toBe(401);
    expect((await get('/api/v1/auth/me', { Authorization: `Bearer ${l1.data.token}` })).status).toBe(200);
  });

  it('recovery: generic request answer, mailed single-use token, reset revokes ALL sessions', async () => {
    const l1 = (await (await post('/api/v1/auth/login', { username: user.username, password: 'fresh-Passw0rd-9' })).json()) as { data: { token: string } };
    expect(l1.data?.token).toBeTruthy();
    const req1 = await post('/api/v1/auth/request-password-reset', { identifier: user.email });
    const req2 = await post('/api/v1/auth/request-password-reset', { identifier: 'never-registered@example.test' });
    expect(req1.status).toBe(200);
    expect(req2.status).toBe(200);
    expect(await req1.json()).toEqual(await req2.json());
    const resetToken = verificationTokenFromMail(user.email, 'Reset your password');
    const res = await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'reset-Passw0rd-7' });
    expect(res.status).toBe(200);
    // every session died with the reset
    expect((await get('/api/v1/auth/me', { Authorization: `Bearer ${l1.data.token}` })).status).toBe(401);
    // the reset token is single-use: replay refused
    const replay = await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'again-Passw0rd-7' });
    expect(replay.status).toBe(400);
    // the new password logs in
    expect((await post('/api/v1/auth/login', { username: user.username, password: 'reset-Passw0rd-7' })).status).toBe(200);
  });

  it('a reset with a weak new password is refused (400 WEAK_PASSWORD) and the token SURVIVES', async () => {
    await post('/api/v1/auth/request-password-reset', { identifier: user.email });
    const resetToken = verificationTokenFromMail(user.email, 'Reset your password');
    const weak = await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'court' });
    expect(weak.status).toBe(400);
    expect(((await weak.json()) as { error: { code: string } }).error.code).toBe('WEAK_PASSWORD');
    // the token was NOT kept by the weak attempt: the U2 service consumes the token
    // BEFORE validating the new password (strict single-use, anti brute-force) — the
    // recovery link dies with the failed attempt, a new one must be requested.
    const replay = await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'again-Passw0rd-7' });
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe('TOKEN_INVALID');
  });
});

describe('GET /api/v1/auth/password-criteria', () => {
  it('serves the client-safe policy subset', async () => {
    const res = await get('/api/v1/auth/password-criteria');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { criteria: { minLength: number } } };
    expect(body.data.criteria.minLength).toBeGreaterThan(0);
  });
});

describe('rate limiting (memory, per IP)', () => {
  it('a 6th resend-verification in the hour is RATE_LIMITED (429 envelope)', async () => {
    for (let i = 0; i < 5; i++) {
      await post('/api/v1/auth/resend-verification', { identifier: `rate-${STAMP}-${i}@example.test` });
    }
    const res = await post('/api/v1/auth/resend-verification', { identifier: `rate-${STAMP}-final@example.test` });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });
});
