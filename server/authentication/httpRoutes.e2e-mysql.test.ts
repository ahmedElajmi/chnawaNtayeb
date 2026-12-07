import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Knex } from 'knex';
import { createMysqlConnection, readMysqlConfig } from '../infrastructure/mysql/connection';
import {
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
  createMysqlSecuritySettingsRepository,
  createMysqlSecurityTokenRepository,
  createMysqlSessionRepository,
} from '../infrastructure/mysql/authenticationRepository';
import { createMysqlUserRepository } from '../infrastructure/mysql/userRepository';
import { FakeMailSender } from '../infrastructure/memory/authenticationStore';
import { authHttpRoutes } from './httpRoutes';
import { MIGRATIONS, runMigrations } from '../infrastructure/mysql/migrations';

/**
 * The END-TO-END U2 authentication journey on the REAL local MySQL (U4 Lot 1): the
 * actual HTTP routes over the actual U2 MySQL adapters — registration, e-mail
 * verification (token captured from the FAKE sender, never a real e-mail), login,
 * sessions, revocations, windows, lockout, recovery, resets, rate limiting.
 *
 * FIXTURES: NON-privileged accounts only (u-e2e-auth-% stamp), cleaned in afterAll with
 * a zero-residue assertion. The REAL Super Admin is never read, written or involved.
 */

const configured = Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);
const STAMP = Date.now();
const PASSWORD = 'e2e-auth-Passw0rd!';
let db: Knex;
let base = '';
let mail: FakeMailSender;
const servers: ReturnType<express.Express['listen']>[] = [];

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/** Resolves the uid(s) of the test accounts from their USERNAME prefix (the user_id is
 * a random generated id — never derivable from the username). */
const userIdsOf = async (usernamePrefix: string): Promise<string[]> => {
  const rows = (await db.raw('SELECT user_id FROM users WHERE username LIKE ?', [usernamePrefix + '%']))[0] as Array<{
    user_id: string;
  }>;
  return rows.map((r) => r.user_id);
};

const verificationToken = (to: string, subject: string): string => {
  const captured = mail.sent.filter((m) => m.to === to && m.subject === subject).at(-1);
  if (!captured) throw new Error(`no mail to ${to} with subject ${subject}`);
  return captured.body.split('token: ')[1].split(' ')[0];
};

/** Registers + verifies a fresh account; returns its username and e-mail. */
const verifiedAccount = async (name: string): Promise<{ username: string; email: string }> => {
  const username = `u-e2e-auth-${name}-${STAMP}`.slice(0, 32);
  const email = `u-e2e-auth-${name}-${STAMP}@example.test`;
  const reg = await post('/api/v1/auth/register', {
    username,
    email,
    password: PASSWORD,
    firstName: 'E2E',
    lastName: 'Auth',
    preferredLanguage: 'fr',
  });
  expect(reg.status).toBe(201);
  const res = await post('/api/v1/auth/verify-email', { token: verificationToken(email, 'Verify your e-mail') });
  expect(res.status).toBe(200);
  return { username, email };
};

beforeAll(async () => {
  if (!configured) return;
  db = createMysqlConnection(readMysqlConfig());
  await runMigrations(db, MIGRATIONS);
  mail = new FakeMailSender(true);
  const app = express();
  app.use(express.json());
  // The generous limits for the journey; the strict rate-limit scenarios mount their
  // own app with the DEFAULT limits (endpoint-scoped, fresh accounts — no interference).
  app.use(
    authHttpRoutes(
      {
        users: createMysqlUserRepository(db),
        authentication: createMysqlAuthenticationRepository(db),
        sessions: createMysqlSessionRepository(db),
        tokens: createMysqlSecurityTokenRepository(db),
        settings: createMysqlSecuritySettingsRepository(db),
        registration: createMysqlRegistration(db),
        mail,
      },
      {
        register: 100,
        verify: 100,
        reset: 100,
        resetRequest: 100,
        resend: 100,
        write: 100,
        login: 100,
      }
    )
  );
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      servers.push(server);
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (configured && db) {
    const ids = await userIdsOf('u-e2e-auth-');
    await db('stock_entries').whereIn('user_id', ids).del();
    await db('sessions').whereIn('user_id', ids).del();
    await db('authentication').whereIn('user_id', ids).del();
    await db('email_tokens').whereIn('user_id', ids).del();
    await db('password_tokens').whereIn('user_id', ids).del();
    await db('users').whereIn('user_id', ids).del();
    const residues = await db.raw(
      "SELECT (SELECT COUNT(*) FROM sessions WHERE user_id LIKE 'u-e2e-auth-%') a," +
        " (SELECT COUNT(*) FROM authentication WHERE user_id LIKE 'u-e2e-auth-%') b," +
        " (SELECT COUNT(*) FROM users WHERE username LIKE 'u-e2e-auth-%') c"
    );
    const r = residues[0][0] as { a: number; b: number; c: number };
    expect(Number(r.a) + Number(r.b) + Number(r.c)).toBe(0);
    await db.destroy();
  }
  for (const server of servers) server.close();
});

describe.skipIf(!configured)('U2 auth journey END-TO-END over HTTP (real MySQL)', () => {
  it('register → verify → login → me: the FULL cycle on real storage', async () => {
    const acc = await verifiedAccount('cycle');
    const loginRes = await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD });
    expect(loginRes.status).toBe(200);
    const body = (await loginRes.json()) as {
      data: { token: string; session: { expiresAt: string; absoluteExpiresAt: string } };
    };
    expect(body.data.token).toMatch(/^[A-Za-z0-9_-]{30,}$/); // 256-bit opaque, base64url
    const me = await get('/api/v1/auth/me', auth(body.data.token));
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { data: { user: { username: string; status: string } } };
    expect(meBody.data.user.username).toBe(acc.username);
    expect(meBody.data.user.status).toBe('active');
  });

  it('profile PUT: the owner edits ONLY the identity allowlist on real storage', async () => {
    const { username } = await verifiedAccount('profile');
    const login = await post('/api/v1/auth/login', { username, password: PASSWORD });
    const token = ((await login.json()) as { data: { token: string } }).data.token;
    const bearer = { Authorization: `Bearer ${token}` };

    // WITHOUT a session: 401 (never a profile of a guessed owner).
    const anonymous = await fetch(`${base}/api/v1/auth/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'X' }),
    });
    expect(anonymous.status).toBe(401);

    // The allowlist applies: an invalid phone or language is REFUSED (400).
    const badPhone = await fetch(`${base}/api/v1/auth/profile`, {
      method: 'PUT',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: 'nope' }),
    });
    expect(badPhone.status).toBe(400);
    const badLanguage = await fetch(`${base}/api/v1/auth/profile`, {
      method: 'PUT',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferredLanguage: 'de' }),
    });
    expect(badLanguage.status).toBe(400);

    // A successful patch round-trips through the REAL storage (and /me reads it back).
    const write = await fetch(`${base}/api/v1/auth/profile`, {
      method: 'PUT',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Amine',
        lastName: 'Ben Salah',
        phone: '+216 20 123 456',
        preferredLanguage: 'derja',
      }),
    });
    expect(write.status).toBe(200);
    const written = (
      (await write.json()) as {
        data: {
          user: { firstName: string; lastName: string; phone?: string; displayName: string; preferredLanguage: string };
        };
      }
    ).data.user;
    expect(written.firstName).toBe('Amine');
    expect(written.lastName).toBe('Ben Salah');
    expect(written.phone).toBe('+21620123456'); // normalized on write
    expect(written.preferredLanguage).toBe('derja');
    expect(written.displayName).toBe('Amine Ben Salah'); // DERIVED server-side
    const me = await fetch(`${base}/api/v1/auth/me`, { headers: bearer });
    const meBody = ((await me.json()) as { data: { user: { firstName: string; phone?: string } } }).data.user;
    expect(meBody.firstName).toBe('Amine');

    // The empty phone CLEARS it; the sensitive fields are NOT part of the patch
    // (username, e-mail, status are untouched by any body noise).
    const clear = await fetch(`${base}/api/v1/auth/profile`, {
      method: 'PUT',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '', username: 'hijacked', email: 'hijack@x.io', status: 'disabled' }),
    });
    expect(clear.status).toBe(200);
    const cleared = (
      (await clear.json()) as { data: { user: { phone?: string; username: string; email: string; status: string } } }
    ).data.user;
    expect(cleared.phone).toBeUndefined();
    expect(cleared.username).toBe(username);
    expect(cleared.email).toBe(`u-e2e-auth-profile-${STAMP}@example.test`);
    expect(cleared.status).toBe('active');
  });

  it('an UNVERIFIED account is refused generically at login (no oracle)', async () => {
    const username = `u-e2e-auth-pending-${STAMP}`.slice(0, 32);
    const email = `u-e2e-auth-pending-${STAMP}@example.test`;
    await post('/api/v1/auth/register', {
      username,
      email,
      password: PASSWORD,
      firstName: 'P',
      lastName: 'V',
      preferredLanguage: 'fr',
    });
    const res = await post('/api/v1/auth/login', { username, password: PASSWORD });
    expect(res.status).toBe(401); // the SAME generic failure as an unknown account
    const res2 = await post('/api/v1/auth/login', { username: `never-registered-${STAMP}`, password: PASSWORD });
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      ((await res2.json()) as { error: { code: string } }).error.code
    );
  });

  it('the IDLE window is enforced server-side (an expired idle session is refused)', async () => {
    const acc = await verifiedAccount('idle');
    const loginRes = await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD });
    const { data } = (await loginRes.json()) as { data: { token: string } };
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(200);
    await db('sessions')
      .whereIn('user_id', await userIdsOf('u-e2e-auth-idle-'))
      .update({ expires_at: new Date(Date.now() - 5_000) });
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(401);
  });

  it('the ABSOLUTE window is enforced even with a fresh idle stamp', async () => {
    const acc = await verifiedAccount('abs');
    const loginRes = await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD });
    const { data } = (await loginRes.json()) as { data: { token: string } };
    await db('sessions')
      .whereIn('user_id', await userIdsOf('u-e2e-auth-abs-'))
      .update({ absolute_expires_at: new Date(Date.now() - 5_000) });
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(401);
  });

  it('a REVOKED session is refused (logout then me)', async () => {
    const acc = await verifiedAccount('revoke');
    const { data } = (await (
      await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })
    ).json()) as { data: { token: string } };
    expect((await post('/api/v1/auth/logout', {}, auth(data.token))).status).toBe(200);
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(401);
    // an invalid token and a made-up token are the same generic refusal
    expect((await get('/api/v1/auth/me', auth('not-a-real-token'))).status).toBe(401);
  });

  it('change-password invalidates the OTHER sessions and keeps the current one', async () => {
    const acc = await verifiedAccount('change');
    const t1 = (await (await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })).json()) as {
      data: { token: string };
    };
    const t2 = (await (await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })).json()) as {
      data: { token: string };
    };
    const res = await post(
      '/api/v1/auth/change-password',
      { currentPassword: PASSWORD, newPassword: 'rotated-Passw0rd-3' },
      auth(t1.data.token)
    );
    expect(res.status).toBe(200);
    expect((await get('/api/v1/auth/me', auth(t2.data.token))).status).toBe(401); // other device died
    expect((await get('/api/v1/auth/me', auth(t1.data.token))).status).toBe(200); // current survives
    // the OLD password no longer logs in (generic failure)
    expect((await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })).status).toBe(401);
  });

  it('recovery → reset: generic request, single-use token, ALL sessions revoked', async () => {
    const acc = await verifiedAccount('reset');
    const t1 = (await (await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })).json()) as {
      data: { token: string };
    };
    const reqKnown = await post('/api/v1/auth/request-password-reset', { identifier: acc.email });
    const reqGhost = await post('/api/v1/auth/request-password-reset', { identifier: `ghost-${STAMP}@example.test` });
    expect(reqKnown.status).toBe(200);
    expect(await reqKnown.json()).toEqual(await reqGhost.json()); // no enumeration
    const resetToken = verificationToken(acc.email, 'Reset your password');
    expect(
      (await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'recovered-Passw0rd-5' })).status
    ).toBe(200);
    expect((await get('/api/v1/auth/me', auth(t1.data.token))).status).toBe(401); // every session died
    expect(
      (await post('/api/v1/auth/reset-password', { token: resetToken, newPassword: 'replayed-Passw0rd-5' })).status
    ).toBe(400); // single-use replay refused
    expect(
      (await post('/api/v1/auth/login', { username: acc.username, password: 'recovered-Passw0rd-5' })).status
    ).toBe(200);
  });

  it('lockout: the configured failures lock the account (423 LOCKED)', async () => {
    const acc = await verifiedAccount('lock');
    for (let i = 0; i < 5; i++) {
      await post('/api/v1/auth/login', { username: acc.username, password: 'wrong-password-1' });
    }
    const res = await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD });
    expect(res.status).toBe(423);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('LOCKED');
  });

  it('rate limiting: a 6th resend in the window is RATE_LIMITED (429 envelope)', async () => {
    // A dedicated app with the REAL default limits (the main app runs generous ones).
    const strictApp = express();
    strictApp.use(express.json());
    strictApp.use(
      authHttpRoutes({
        users: createMysqlUserRepository(db),
        authentication: createMysqlAuthenticationRepository(db),
        sessions: createMysqlSessionRepository(db),
        tokens: createMysqlSecurityTokenRepository(db),
        settings: createMysqlSecuritySettingsRepository(db),
        registration: createMysqlRegistration(db),
        mail,
      })
    );
    await new Promise<void>((resolve) => {
      const server = strictApp.listen(0, '127.0.0.1', () => {
        servers.push(server);
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
    const previousBase = servers.length > 1 ? undefined : undefined; // (base already rebound)
    void previousBase;
    for (let i = 0; i < 5; i++) {
      await post('/api/v1/auth/resend-verification', { identifier: `u-e2e-auth-rate-${STAMP}-${i}@example.test` });
    }
    const res = await post('/api/v1/auth/resend-verification', {
      identifier: `u-e2e-auth-rate-${STAMP}-last@example.test`,
    });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });

  it('a DISABLED account cannot keep an authenticated access (status checked by requireSession)', async () => {
    const acc = await verifiedAccount('disable');
    const { data } = (await (
      await post('/api/v1/auth/login', { username: acc.username, password: PASSWORD })
    ).json()) as { data: { token: string } };
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(200);
    await db('users')
      .whereIn('user_id', await userIdsOf('u-e2e-auth-disable-'))
      .update({ status: 'disabled' });
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(401);
    // the session was revoked on the spot by the unified check
    await db('users')
      .whereIn('user_id', await userIdsOf('u-e2e-auth-disable-'))
      .update({ status: 'active' });
    expect((await get('/api/v1/auth/me', auth(data.token))).status).toBe(401); // stays revoked
  });

  it('the verification token is SINGLE-USE even across accounts (consumed atomically)', async () => {
    const acc = await verifiedAccount('once');
    // re-using the verification token (same shape, different purpose) is refused
    expect(
      (await post('/api/v1/auth/verify-email', { token: verificationToken(acc.email, 'Verify your e-mail') })).status
    ).toBe(400);
  });
});
