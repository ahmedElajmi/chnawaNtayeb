import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Knex } from 'knex';
import { createMysqlConnection, readMysqlConfig } from '../infrastructure/mysql/connection';
import {
  createMysqlSessionRepository,
  createMysqlSecuritySettingsRepository,
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
  createMysqlSecurityTokenRepository,
} from '../infrastructure/mysql/authenticationRepository';
import { createMysqlUserRepository } from '../infrastructure/mysql/userRepository';
import { createMysqlAuthorizationPort } from '../infrastructure/mysql/authorizationRepository';
import { createMysqlMfaRepository } from '../infrastructure/mysql/mfaRepository';
import { bindMfaRuntime } from '../authentication/mfa/runtime';
import { MIGRATIONS, runMigrations } from '../infrastructure/mysql/migrations';
import { FakeMailSender } from '../infrastructure/memory/authenticationStore';
import { authHttpRoutes } from '../authentication/httpRoutes';
import { mfaHttpRoutes } from '../authentication/mfa/httpRoutes';
import { TOTP, Secret } from 'otpauth';
import { createUserSessionHttpBridge } from '../authentication/sessionHttp';
import { kitchenRoutes } from './kitchenRoutes';
import { dataRoutes } from './dataRoutes';
import { adminDataRoutes } from './adminDataRoutes';
import { backofficeHttpRoutes } from '../authorization/backofficeHttpRoutes';
import { createU3IdentityResolver } from '../authorization/identityHttp';
import { createSensitiveStepUpGuard } from '../authorization/stepUpPolicy';
import { ADMIN_PERMISSION, CATALOG_PUBLISH_PERMISSION, CONTENT_MANAGE_PERMISSION } from '@/core/authorization';
import { createMysqlStorageWorld, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import { resetWatermarks } from '../storage/watermark';
import { hashPassword } from '../authentication/security';

/**
 * The END-TO-END cutover journey on the REAL local MySQL (Lot 2): every migrated
 * consumer answers through the SAME U2 opaque sessions and the U3 permission authority,
 * against the real persisted accounts, sessions, roles and assignments.
 *
 * FIXTURES (all cleaned in afterAll with a residue assertion): two NON-privileged test
 * accounts — one carrying a real U3 role with the backoffice permissions, one plain —
 * and their authentication/session/role rows. The real Super Admin is only READ (one
 * assertion that its system-role attachment is untouched); it is never written.
 */

const configured = Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);
const PASSWORD = 'cutover-e2e-Passw0rd!';
const STAMP = Date.now();
const managerUsername = `u-e2e-cut-mgr${STAMP}`.slice(0, 32);
const plainUsername = `u-e2e-cut-plain${STAMP}`.slice(0, 32);
const managerEmail = `u-e2e-cut-mgr${STAMP}@example.test`;
const plainEmail = `u-e2e-cut-plain${STAMP}@example.test`;
const roleName = `cut-e2e-managers-${STAMP}`;

let db: Knex;
let base = '';
let managerToken = '';
let plainToken = '';
let managerTotp: TOTP | null = null;
let mfaPeriod = 0;
/** Each MFA verification advances the timestep (consumed timesteps stay consumed). */
const nextManagerCode = (): string => managerTotp!.generate({ timestamp: Date.now() + ++mfaPeriod * 30_000 });
const managerUserId = { value: '' };
const plainUserId = { value: '' };
const createdRoleId = { value: '' };
const servers: ReturnType<express.Express['listen']>[] = [];
// R-2' E2E references (assigned in beforeAll): the auth deps for a PROOFLESS service
// login (the raw `login` records NO step-up — unlike every HTTP login), the bound
// runtime and the identity resolver for a dedicated controlled-clock app.
let prooflessLogin: ((username: string) => Promise<string>) | null = null;
let e2eMfa: import('../authentication/mfa/ports').MfaServiceDeps | null = null;
let managerRecoveryCodes: string[] = []; // spare one-time codes (independent of the TOTP timestep window)
let e2eResolver: import('../authorization/identityHttp').IdentityResolver | null = null;
const R2P_RECIPE = {
  id: 'r2p-r1',
  name_fr: 'Ojja',
  name_derja: 'ojja',
  name_ar: 'أوجة',
  description_fr: 'd',
  description_derja: 'd',
  description_ar: 'd',
  prep_time_minutes: 10,
  cook_time_minutes: 20,
  base_servings: 2,
  estimated_cost_tnd: 5,
  ingredients: [{ ingredient_id: 'i1', quantity_base: 2 }],
  steps: [{ instruction_fr: 'cuire' }],
};

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const put = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

let storageWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!storageWorld) throw new Error('MySQL storage world missing — set MYSQL_* (incl. MYSQL_ROOT_PASSWORD) in .env');
  return storageWorld;
};

beforeAll(async () => {
  if (!configured) return;
  db = createMysqlConnection(readMysqlConfig());
  await runMigrations(db, MIGRATIONS);
  resetWatermarks();
  // The business DataStore surface runs on the REAL MySQL engine now (GO M1) — its own
  // disposable scratch database, dropped whole in afterAll (no residue in the suite base).
  storageWorld = await createMysqlStorageWorld();

  const users = createMysqlUserRepository(db);
  const sessions = createMysqlSessionRepository(db);
  const settings = createMysqlSecuritySettingsRepository(db);
  const registration = createMysqlRegistration(db);
  const authorization = createMysqlAuthorizationPort(db);
  const deps = {
    users,
    authentication: createMysqlAuthenticationRepository(db),
    settings,
    sessions,
    tokens: createMysqlSecurityTokenRepository(db),
    registration,
    mail: new FakeMailSender(true),
    mfaRepository: createMysqlMfaRepository(db),
    now: () => Date.now(),
  };
  // The MFA runtime is bound through the ONE shared helper of app.ts (audit D-1/D-2):
  // the E2E world and the production world share the EXACT same binding code path —
  // a test-only AES-256-GCM key, the U3 privilege oracle as the "required" authority.
  const mfaService = bindMfaRuntime(deps, {
    key: Buffer.from('77'.repeat(32), 'hex'),
    privilegedOf: (userId: string) => authorization.can(userId, ADMIN_PERMISSION),
    issuer: 'Cutover E2E',
  });
  if (!mfaService) throw new Error('the E2E world MUST have a bound MFA runtime');

  const nowMs = Date.now();
  const manager = await registration.registerAccount({
    user: {
      userId: '',
      username: managerUsername,
      email: managerEmail,
      firstName: 'Mia',
      lastName: 'Manager',
      preferredLanguage: 'fr',
      status: 'active',
    },
    passwordPhc: await hashPassword(PASSWORD),
    now: nowMs,
  });
  const plain = await registration.registerAccount({
    user: {
      userId: '',
      username: plainUsername,
      email: plainEmail,
      firstName: 'Paul',
      lastName: 'Plain',
      preferredLanguage: 'fr',
      status: 'active',
    },
    passwordPhc: await hashPassword(PASSWORD),
    now: nowMs,
  });
  managerUserId.value = manager.userId;
  plainUserId.value = plain.userId;
  // The manager carries a REAL U3 role (registry-validated permission ids).
  const role = await authorization.createRole(
    roleName,
    [ADMIN_PERMISSION, CATALOG_PUBLISH_PERMISSION, CONTENT_MANAGE_PERMISSION],
    nowMs
  );
  createdRoleId.value = role.roleId;
  await authorization.grantUserRole(manager.userId, role.roleId, nowMs);

  const bridge = createUserSessionHttpBridge({ users, sessions, settings }).verifyBearerToken;
  const resolver = createU3IdentityResolver({ verifyBearerToken: bridge, authorization });
  const store = m1().store; // the business DataStore is out of the cutover scope (its own scratch DB)

  const app = express();
  app.use(express.json());
  app.use(authHttpRoutes(deps, { login: 500, verify: 500, write: 500 }));
  app.use(mfaHttpRoutes({ auth: deps, mfa: mfaService }, { verify: 500, enroll: 500, write: 500, stepUp: 500 }));
  app.use(
    backofficeHttpRoutes({
      auth: { users, authentication: deps.authentication, sessions, settings },
      authorization,
      authorizationService: { users, port: authorization, critical: authorization.critical },
      mfa: mfaService,
    })
  );
  const sensitiveStepUp = createSensitiveStepUpGuard({
    mfa: mfaService,
    verifyBearerSession: createUserSessionHttpBridge({ users, sessions, settings }).verifyBearerSession,
    fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
  });
  app.use(kitchenRoutes(store, { sessionVerifier: bridge, syncLimit: 1000 }));
  app.use(dataRoutes(store, resolver, sensitiveStepUp));
  app.use(adminDataRoutes(store, resolver, users, sensitiveStepUp));
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      servers.push(server);
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });

  prooflessLogin = async (username: string) => {
    const { login } = await import('../authentication/service');
    return (await login(deps, { username, password: PASSWORD })).token;
  };
  e2eMfa = mfaService;
  e2eResolver = resolver;

  plainToken = (
    await post('/api/v1/auth/login', { username: plainUsername, password: PASSWORD }).then(
      (r) => r.json() as Promise<{ data: { token: string } }>
    )
  ).data.token;
  expect(plainToken).not.toBe('');
  // The manager is PRIVILEGED: the first login yields the once-shown enrollment
  // (secret) and the session comes ONLY from the challenge finalization — the SAME
  // MFA policy as production.
  const first = await post('/api/v1/auth/login', { username: managerUsername, password: PASSWORD });
  const firstBody = (await first.json()) as { data: { purpose: string; secretBase32?: string; challenge: string } };
  expect(firstBody.data.purpose).toBe('enroll');
  const totp = new TOTP({
    issuer: 'Cutover E2E',
    label: managerEmail,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(firstBody.data.secretBase32!),
  });
  managerTotp = totp;
  const confirm = await post('/api/v1/auth/mfa/challenge/enroll', {
    challenge: firstBody.data.challenge,
    code: totp.generate(),
  });
  expect(confirm.status).toBe(200);
  const confirmedBody = (await confirm.json()) as { data: { token: string; recoveryCodes?: string[] } };
  managerToken = confirmedBody.data.token;
  managerRecoveryCodes = confirmedBody.data.recoveryCodes ?? [];
  expect(managerToken).not.toBe('');
});

afterAll(async () => {
  await storageWorld?.close();
  storageWorld = null;
  if (configured && db) {
    // Teardown of EVERYTHING the journey created (order follows the FKs), then a residue
    // assertion — the system role and the real Super Admin stay untouched.
    const ids = [managerUserId.value, plainUserId.value].filter((id) => id.length > 0);
    if (createdRoleId.value) {
      await db('user_roles').where('role_id', createdRoleId.value).del();
      await db('role_permissions').where('role_id', createdRoleId.value).del();
      await db('roles').where('role_id', createdRoleId.value).del();
    }
    if (ids.length > 0) {
      await db('mfa_stepups').whereIn('user_id', ids).del();
      await db('mfa_totp_used').whereIn('user_id', ids).del();
      await db('mfa_recovery_codes').whereIn('user_id', ids).del();
      await db('mfa_challenges').whereIn('user_id', ids).del();
      await db('mfa_credentials').whereIn('user_id', ids).del();
      await db('mfa_enrollments').whereIn('user_id', ids).del();
      await db('sessions').whereIn('user_id', ids).del();
      await db('authentication').whereIn('user_id', ids).del();
      await db('user_roles').whereIn('user_id', ids).del();
      await db('users').whereIn('user_id', ids).del();
    }
    const residues = await db.raw(
      "SELECT (SELECT COUNT(*) FROM sessions WHERE user_id LIKE 'u-e2e-cut-%') a," +
        " (SELECT COUNT(*) FROM authentication WHERE user_id LIKE 'u-e2e-cut-%') b," +
        " (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.user_id = ur.user_id WHERE u.username LIKE 'u-e2e-cut-%') c," +
        " (SELECT COUNT(*) FROM users WHERE username LIKE 'u-e2e-cut-%') d," +
        " (SELECT COUNT(*) FROM roles WHERE name LIKE 'cut-e2e-managers-%') e," +
        " (SELECT COUNT(*) FROM mfa_credentials mc JOIN users u ON u.user_id = mc.user_id WHERE u.username LIKE 'u-e2e-cut-%') f"
    );
    const r = residues[0][0] as { a: number; b: number; c: number; d: number; e: number; f: number };
    expect(Number(r.a) + Number(r.b) + Number(r.c) + Number(r.d) + Number(r.e) + Number(r.f)).toBe(0);
    await db.destroy();
  }
  for (const server of servers) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('the U2/U3 cutover on the real MySQL', () => {
  it('logs the manager in through the backoffice (U2 session + U3 authorization.manage + MFA)', async () => {
    if (!configured) return;
    // The backoffice login of an ENROLLED privileged account answers a challenge
    // (never a token): the finalization goes through the U2 MFA verify.
    const login = await post('/admin/api/login', { username: managerUsername, password: PASSWORD });
    expect(login.status).toBe(200);
    const body = (await login.json()) as { mfaRequired: boolean; challenge: string; purpose: string };
    expect(body.mfaRequired).toBe(true);
    expect(body.purpose).toBe('verify');
    const verify = await post('/api/v1/auth/mfa/verify', { challenge: body.challenge, code: nextManagerCode() });
    expect(verify.status).toBe(200);
    const verified = (await verify.json()) as { data: { token: string } };
    const adminVerify = await get('/admin/api/verify', auth(verified.data.token));
    expect(adminVerify.status).toBe(200);
    const v = (await adminVerify.json()) as { valid: boolean; user: { username: string } };
    expect(v.valid).toBe(true);
    expect(v.user.username).toBe(managerUsername);
  });

  it('refuses the backoffice to a real U2 account WITHOUT authorization.manage', async () => {
    if (!configured) return;
    const login = await post('/admin/api/login', { username: plainUsername, password: PASSWORD });
    expect(login.status).toBe(401); // authenticated but not an administrator: generic failure
  });

  it('drives the kitchen through the unified U2 bridge on MySQL', async () => {
    if (!configured) return;
    const push = await put(
      '/api/kitchen',
      { sections: {} },
      { ...auth(managerToken), 'X-Kitchen-Protocol-Version': '1' }
    );
    expect(push.status).toBe(200);
    const read = await get('/api/kitchen', { ...auth(managerToken), 'X-Kitchen-Protocol-Version': '1' });
    expect(read.status).toBe(200);
    // A forged token has NO session behind it and NO legacy path accepts it.
    const forged = await get('/api/kitchen', { ...auth('forged-token-no-session'), 'X-Kitchen-Protocol-Version': '1' });
    expect(forged.status).toBe(401);
  });

  // Audit D-1 regression: a privileged login NEVER buys a DataStore-capable session
  // without the MFA proof — the challenge is not a token, and the resolver closes the
  // privileged DataStore surface to anything but a full U2 session.
  it('the privileged login NEVER yields a DataStore-capable session without the MFA proof (audit D-1)', async () => {
    if (!configured) return;
    const login = await post('/api/v1/auth/login', { username: managerUsername, password: PASSWORD });
    const body = (await login.json()) as { data: { mfaRequired: boolean; challenge: string; token?: string } };
    expect(body.data.mfaRequired).toBe(true);
    expect(body.data.token).toBeUndefined(); // the password alone never returns a token
    // The challenge is NOT a session: the privileged DataStore surface stays closed.
    const push = await put(
      '/api/kitchen',
      { sections: {} },
      { ...auth(body.data.challenge), 'X-Kitchen-Protocol-Version': '1' }
    );
    expect(push.status).toBe(401);
    const accounts = await get('/admin/api/accounts', auth(body.data.challenge));
    expect(accounts.status).toBe(403); // the DataStore resolver answers 403 to a visitor
    const publish = await post('/admin/api/settings/publish', {}, auth(body.data.challenge));
    expect(publish.status).toBe(403); // the DataStore resolver answers 403 to a visitor
  });

  it('serves the accounts directory from the U2 accounts (manager only)', async () => {
    if (!configured) return;
    const page = await get('/admin/api/accounts?limit=100', auth(managerToken));
    expect(page.status).toBe(200);
    const data = (await page.json()) as { total: number; items: Array<{ uid: string; email: string }> };
    expect(data.items.map((i) => i.uid)).toContain(managerUserId.value);
    expect(data.items.map((i) => i.uid)).toContain(plainUserId.value);
    const lookup = await get(`/admin/api/accounts/lookup?email=${encodeURIComponent(plainEmail)}`, auth(managerToken));
    expect(lookup.status).toBe(200);
    const found = (await lookup.json()) as { account: { uid: string } | null };
    expect(found.account?.uid).toBe(plainUserId.value);
    // A plain account is NOT a manager: the U3 gate refuses the directory.
    expect((await get('/admin/api/accounts', auth(plainToken))).status).toBe(403);
    // An anonymous caller too.
    expect((await get('/admin/api/accounts')).status).toBe(403);
  });

  it('writes the team ONLY through the U3 mutations (grant then revoke, guarded)', async () => {
    if (!configured) return;
    const grant = await post(
      `/admin/api/authorization/users/${plainUserId.value}/roles`,
      { roleId: createdRoleId.value },
      auth(managerToken)
    );
    expect(grant.status).toBe(200);
    const view = await get(`/admin/api/authorization/users/${plainUserId.value}`, auth(managerToken));
    expect(view.status).toBe(200);
    const v = (await view.json()) as { data: { roleIds: string[] } };
    expect(v.data.roleIds).toContain(createdRoleId.value);
    const revoke = await fetch(
      `${base}/admin/api/authorization/users/${plainUserId.value}/roles/${createdRoleId.value}`,
      {
        method: 'DELETE',
        headers: auth(managerToken),
      }
    );
    expect(revoke.status).toBe(200);
  });

  it("the GENERIC data endpoints refuse sensitive direct writes without a fresh step-up, accept them with one, refuse an expired one — drafts stay open (audit R-2')", async () => {
    if (!configured) return;
    expect(e2eMfa).not.toBeNull();
    expect(e2eResolver).not.toBeNull();
    expect(prooflessLogin).not.toBeNull();
    // A REAL MySQL session obtained through the raw service login: it records NO
    // step-up proof (unlike every HTTP login) — the "no proof at all" case.
    const proofless = await prooflessLogin!(managerUsername);
    // WITHOUT a proof: every sensitive direct verb is refused (PUT, DELETE, batch, replace).
    expect((await put('/api/data/recipes/r2p-r1', { doc: R2P_RECIPE }, auth(proofless))).status).toBe(403);
    expect(
      (await fetch(base + '/api/data/recipes/r2p-r1', { method: 'DELETE', headers: auth(proofless) })).status
    ).toBe(403);
    expect((await post('/api/data/recipes', { docs: [{ ...R2P_RECIPE, id: 'r2p-r2' }] }, auth(proofless))).status).toBe(
      403
    );
    expect(
      (await post('/api/data/recipes/replace', { docs: [{ ...R2P_RECIPE, id: 'r2p-r3' }] }, auth(proofless))).status
    ).toBe(403);
    // themes: a direct write is a potential instant publication → sensitive too.
    expect((await put('/api/data/themes/r2p-t1', { doc: { id: 'r2p-t1' } }, auth(proofless))).status).toBe(403);
    // Activity does NOT renew the proof: the authenticated read below touches the
    // session (the U2 renewal) — the write stays refused after it.
    expect((await get('/api/v1/auth/me', auth(proofless))).status).toBe(200); // the read renews the SESSION, not the proof
    expect((await put('/api/data/recipes/r2p-r1', { doc: R2P_RECIPE }, auth(proofless))).status).toBe(403);
    // A proof earned by ANOTHER session is not this session's proof (session-bound).
    const otherSession = await post('/api/v1/auth/login', { username: managerUsername, password: PASSWORD });
    const otherBody = (await otherSession.json()) as { data: { challenge?: string } };
    // A spare RECOVERY code finalizes this second login (one-time, hashed, independent
    // of the ±1 TOTP window the file's earlier verifications already consumed).
    const otherVerify = await post('/api/v1/auth/mfa/verify', {
      challenge: otherBody.data.challenge,
      code: managerRecoveryCodes[0],
    });
    expect(otherVerify.status).toBe(200);
    expect((await put('/api/data/recipes/r2p-r1', { doc: R2P_RECIPE }, auth(proofless))).status).toBe(403);
    // The DRAFTS are preserved (U3 gate only, no step-up): the admin-read collection.
    expect(
      (await put('/api/data/migration_region_ids/r2p-m1', { doc: { id: 'r2p-m1' } }, auth(proofless))).status
    ).toBe(200);

    // WITH the fresh proof (the manager's MFA-finalized session): the same verbs open.
    expect((await put('/api/data/recipes/r2p-r1', { doc: R2P_RECIPE }, auth(managerToken))).status).toBe(200);
    expect(
      (await post('/api/data/recipes', { docs: [{ ...R2P_RECIPE, id: 'r2p-r2' }] }, auth(managerToken))).status
    ).toBe(200);
    expect(
      (await fetch(base + '/api/data/recipes/r2p-r1', { method: 'DELETE', headers: auth(managerToken) })).status
    ).toBe(200);
    // The proof is BOUND to the session: after the logout the session is DEAD — the
    // U3 resolver sees a visitor and the write is refused (fail-closed; the proof row
    // itself is unusable without a live session).
    const logout = await post('/api/v1/auth/logout', {}, auth(managerToken));
    expect(logout.status).toBe(200);
    expect((await put('/api/data/recipes/r2p-r1', { doc: R2P_RECIPE }, auth(managerToken))).status).toBe(403);

    // The AGE-OUT is a server-side check: a dedicated app whose guard reads a
    // controlled clock (the proofs stay recorded with the real time — only the
    // guard's view of "now" moves).
    let guardNow = Date.now();
    const appC = express();
    appC.use(express.json());
    const controlledGuard = createSensitiveStepUpGuard({
      mfa: { ...e2eMfa!, now: () => guardNow },
      verifyBearerSession: createUserSessionHttpBridge({
        users: createMysqlUserRepository(db),
        sessions: createMysqlSessionRepository(db),
        settings: createMysqlSecuritySettingsRepository(db),
      }).verifyBearerSession,
      fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
    });
    appC.use(dataRoutes(m1().fresh(), e2eResolver!, controlledGuard));
    const putC = (path: string, body: unknown, headers: Record<string, string>) =>
      new Promise<Response>((resolve) => {
        const server = appC.listen(0, '127.0.0.1', () => {
          const port = (server.address() as AddressInfo).port;
          fetch(`http://127.0.0.1:${port}${path}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(body),
          }).then(async (res) => {
            server.close();
            resolve(res);
          });
        });
      });
    // A REAL MFA login (through the main app): its session carries the fresh proof.
    const realLogin = await post('/api/v1/auth/login', { username: managerUsername, password: PASSWORD });
    const realBody = (await realLogin.json()) as { data: { challenge: string } };
    const realVerify = await post('/api/v1/auth/mfa/verify', {
      challenge: realBody.data.challenge,
      code: managerRecoveryCodes[1],
    });
    expect(realVerify.status).toBe(200);
    const provenToken = ((await realVerify.json()) as { data: { token: string } }).data.token;
    expect((await putC('/api/data/recipes/r2p-r4', { doc: R2P_RECIPE }, auth(provenToken))).status).toBe(200);
    guardNow += 16 * 60_000; // > the 15-min TTL: the SAME proof is now expired
    expect((await putC('/api/data/recipes/r2p-r5', { doc: R2P_RECIPE }, auth(provenToken))).status).toBe(403);
    guardNow = Date.now(); // the age check is the gate: back within the TTL, valid again
    expect((await putC('/api/data/recipes/r2p-r6', { doc: R2P_RECIPE }, auth(provenToken))).status).toBe(200);
  });

  it('the BACKOFFICE MFA login flow over real MySQL: a challenge is NEVER a token, the second factor finalizes, the enrollment is refused there (fail-closed by design)', async () => {
    if (!configured) return;
    // A plain (non-admin) account authenticates but is NOT an administrator: the backoffice
    // answers the GENERIC credential failure — it never reveals which accounts exist.
    const plain = await post('/admin/api/login', { username: plainUsername, password: PASSWORD });

    expect(plain.status).toBe(401);
    // The enrolled MANAGER: the password match yields a challenge, no token yet.
    const first = await post('/admin/api/login', { username: managerUsername, password: PASSWORD });

    expect(first.status).toBe(200);
    const challengeRes = (await first.json()) as {
      mfaRequired: boolean;
      challenge: string;
      purpose: string;
      token?: string;
    };
    expect(challengeRes.mfaRequired).toBe(true);
    expect(challengeRes.purpose).toBe('verify');
    expect(challengeRes.token).toBeUndefined(); // a challenge is NOT a session
    // A wrong code fails INSIDE the budget, the SAME challenge still finalizes after —
    // (R-3 bounded retry, consumed only by a success).
    const wrong = await post('/api/v1/auth/mfa/verify', { challenge: challengeRes.challenge, code: '000000' });

    expect(wrong.status).toBe(401);
    const done = await post('/api/v1/auth/mfa/verify', {
      challenge: challengeRes.challenge,
      code: managerRecoveryCodes[2],
    });
    expect(done.status).toBe(200);
    const { token } = ((await done.json()) as { data: { token: string } }).data;
    expect(token).toBeTruthy();
    // The challenge is single-use: replaying it (fresh code) is refused.
    const replay = await post('/api/v1/auth/mfa/verify', {
      challenge: challengeRes.challenge,
      code: managerRecoveryCodes[3],
    });

    expect(replay.status).toBe(401);
    // The obtained token IS the backoffice session (U2 + U3 admin-gate + MFA obligations).
    const verified = await fetch(`${base}/admin/api/verify`, { headers: auth(token) });
    expect(verified.status).toBe(200);
    expect(((await verified.json()) as { valid?: boolean }).valid).toBe(true);
  });

  it('a DOUBLE submission of a sensitive write causes NO double effect on real MySQL (idempotence, Lot 3)', async () => {
    if (!configured) return;
    // A REAL MFA login: the double submission is tried with a session whose proof is fresh.
    const dblLogin = await post('/api/v1/auth/login', { username: managerUsername, password: PASSWORD });
    const dblChallenge = ((await dblLogin.json()) as { data: { challenge: string } }).data.challenge;
    const dblVerify = await post('/api/v1/auth/mfa/verify', { challenge: dblChallenge, code: managerRecoveryCodes[4] });
    expect(dblVerify.status).toBe(200);
    const dblToken = ((await dblVerify.json()) as { data: { token: string } }).data.token;
    const once = await put('/api/data/recipes/r2p-dbl', { doc: { ...R2P_RECIPE, id: 'r2p-dbl' } }, auth(dblToken));
    expect(once.status).toBe(200);
    const again = await put('/api/data/recipes/r2p-dbl', { doc: { ...R2P_RECIPE, id: 'r2p-dbl' } }, auth(dblToken));
    expect(again.status).toBe(200); // the retry is accepted — and it lands the SAME document (upsert)
    // Exactly one document behind this id, with the written content (never appended,
    // never duplicated): the PK and the upsert semantics are the idempotence.
    const doc = await fetch(`${base}/api/data/recipes/r2p-dbl`, { headers: auth(dblToken) });
    expect(doc.status).toBe(200);
    const stored = ((await doc.json()) as { doc?: { name_fr?: string; ingredients?: unknown[] } }).doc;
    expect(stored?.name_fr).toBe('Ojja');
    expect(stored?.ingredients).toHaveLength(1); // a double-write would have appended a second row
  });

  it('finds the real Super Admin system role untouched (read-only assertion)', async () => {
    if (!configured) return;
    const rows = await db.raw(
      "SELECT COUNT(*) AS n FROM user_roles WHERE role_id = 'ROL_89800856836742385472' AND user_id = 'u-mx9e6u5u-u1rmuyf12n'"
    );
    expect(Number((rows[0][0] as { n: number }).n)).toBe(1);
    const system = await db.raw('SELECT COUNT(*) AS n FROM roles WHERE is_system = 1');
    expect(Number((system[0][0] as { n: number }).n)).toBe(1);
  });
});
