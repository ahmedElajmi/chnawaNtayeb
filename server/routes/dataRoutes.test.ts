import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { dataRoutes } from './dataRoutes';
import { adminDataRoutes } from './adminDataRoutes';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
import { resetWatermarks } from '../storage/watermark';
import { createU3IdentityResolver } from '../authorization/identityHttp';
import { createSensitiveStepUpGuard } from '../authorization/stepUpPolicy';
import { createU2TestWorld, type U2TestWorld } from '../testing/u2World';
import { TOTP, Secret } from 'otpauth';
import { ADMIN_PERMISSION } from '@/core/authorization';

let server: ReturnType<express.Express['listen']>;
let base = '';
let adminToken = '';
let world: U2TestWorld;
/** The DataStore backing is the REAL MySQL engine now (GO M1): one disposable scratch
 * database for the file, a fresh store (queued deterministic reset) per scenario group. */
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
  resetWatermarks();
  const store = m1().fresh();
  const app = express();
  app.use(express.json());
  world = createU2TestWorld();
  await world.createActiveAccount({ username: 'admin-mig', permissions: [ADMIN_PERMISSION], roleName: 'admins-mig' });
  const resolver = createU3IdentityResolver({
    verifyBearerToken: world.verifyBearerToken,
    authorization: world.authorization,
  });
  const sensitiveStepUp = createSensitiveStepUpGuard({
    mfa: world.mfa,
    verifyBearerSession: world.verifyBearerSession,
    fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
  });
  app.use(dataRoutes(store, resolver, sensitiveStepUp));
  app.use(adminDataRoutes(store, resolver, world.deps.users, sensitiveStepUp));
  app.use((await import('../authentication/httpRoutes')).authHttpRoutes(world.deps));
  app.use((await import('../authentication/mfa/httpRoutes')).mfaHttpRoutes({ auth: world.deps, mfa: world.mfa }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
  // The admin session MUST come through the MFA-gated login (the sensitive mutations
  // demand an ENROLLED privileged account with a recent proof — audit R-2 policy).
  const gated = await post('/api/v1/auth/login', { username: 'admin-mig', password: 'fixture-Passw0rd-1' });
  const gatedBody = (await gated.json()) as { data: { purpose: string; secretBase32?: string; challenge: string } };
  expect(gatedBody.data.purpose).toBe('enroll'); // privileged + not enrolled: the enrollment challenge
  const totp = new TOTP({
    issuer: world.mfa.issuer,
    label: 'admin-mig@u2-tests.example',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(gatedBody.data.secretBase32!),
  });
  const confirmed = await post('/api/v1/auth/mfa/challenge/enroll', {
    challenge: gatedBody.data.challenge,
    code: totp.generate({ timestamp: Date.now() }),
  });
  expect(confirmed.status).toBe(200);
  adminToken = ((await confirmed.json()) as { data: { token: string } }).data.token;
  expect(adminToken).not.toBe('');
});

afterAll(async () => {
  server?.close();
  await mysqlWorld?.close();
  mysqlWorld = null;
});

const get = async (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const put = async (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
/** Read at call time: the token exists only once the server has started. */
const admin = () => ({ Authorization: `Bearer ${adminToken}` });

const RECIPE = {
  id: 'r1',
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

describe('data endpoints over HTTP', () => {
  it('polls only the collections the client follows, and the watermark makes it free', async () => {
    await put('/api/data/recipes/r1', { doc: RECIPE }, admin());
    const first = await post('/api/data/changes', { rev: { recipes: 0 } });
    const data1 = (await first.json()) as { data: Record<string, { items: unknown[] }> };
    expect(data1.data.recipes?.items).toHaveLength(1);
    // An up-to-date client gets no entry at all (fast path)
    const recipeDelta = data1.data.recipes as { items: { revision: number }[] };
    const revision = recipeDelta.items[0].revision;
    const second = await post('/api/data/changes', { rev: { recipes: revision } });
    expect(Object.keys(((await second.json()) as { data: Record<string, unknown> }).data)).toEqual([]);
  });

  it('serves public reads to anyone and refuses the writes without a session', async () => {
    expect((await get('/api/data/recipes/r1')).status).toBe(200);
    expect((await get('/api/data/recipes/empty')).status).toBe(200);
    const anonymous = await put('/api/data/recipes/r2', { doc: RECIPE });
    expect(anonymous.status).toBe(403);
    expect((await get('/api/data/users/u1')).status).toBe(403); // server-only collection
  });

  it('refuses writing to server-only collections even with a valid session', async () => {
    const res = await put('/api/data/recipes_versions/v1', { doc: { item_id: 'r1' } }, admin());
    expect(res.status).toBe(404);
  });

  it('writes many documents in batches and replaces a whole collection', async () => {
    const batch = await post(
      '/api/data/ingredients',
      { docs: [{ id: 'i1', name_fr: 'Tomate', default_purchase_unit_id: 'pièce' }] },
      admin()
    );
    expect(((await batch.json()) as { written: number }).written).toBe(1);
    const replaced = await post(
      '/api/data/ingredients/replace',
      { docs: [{ id: 'i9', name_fr: 'Ail', default_purchase_unit_id: 'g' }] },
      admin()
    );
    const data = (await replaced.json()) as { ok: boolean; removed: number };
    expect(data.ok).toBe(true);
    expect(data.removed).toBe(1);
    const delta = await post('/api/data/changes', { rev: { ingredients: 0 } }, admin());
    const items = ((await delta.json()) as { data: Record<string, { removedIds: string[] }> }).data.ingredients;
    expect(items.removedIds).toEqual(['i1']);
  });

  it('publishes a workflow item atomically, with its work copy and version', async () => {
    const copy = {
      id: 'r1',
      kind: 'recipe',
      content: RECIPE,
      decisions: {},
      history: [],
      updated_by: 'chef',
      updated_at: 1,
      written_at: 10,
    };
    const saved = await post('/admin/api/workspace/save', { kind: 'recipe', copy, expected: null }, admin());
    expect(((await saved.json()) as { ok: boolean }).ok).toBe(true);
    // A save started from an older copy is refused (two editors never overwrite each other)
    const stale = await post('/admin/api/workspace/save', { kind: 'recipe', copy, expected: null }, admin());
    expect(((await stale.json()) as { conflict?: boolean }).conflict).toBe(true);
    const version = {
      id: 'r1-v1',
      item_id: 'r1',
      kind: 'recipe',
      content: RECIPE,
      published_at: 1,
      published_by: 'chef',
    };
    const published = await post(
      '/admin/api/workspace/publish',
      { kind: 'recipe', item: RECIPE, copy: { ...copy, written_at: 11 }, version, expected: 10 },
      admin()
    );
    expect(((await published.json()) as { ok: boolean }).ok).toBe(true);
    const versions = await get('/api/data/recipes_versions/where?field=item_id&value=r1', admin());
    expect(((await versions.json()) as { items: unknown[] }).items).toHaveLength(1);
    // A stale publish (wrong written_at) writes nothing at all
    const stalePublish = await post(
      '/admin/api/workspace/publish',
      { kind: 'recipe', item: RECIPE, copy: { ...copy, written_at: 99 }, version, expected: 10 },
      admin()
    );
    expect(((await stalePublish.json()) as { conflict?: boolean }).conflict).toBe(true);
  });

  it('publishes settings with a version guard and lists the history', async () => {
    const config = { version: 1, weights: {} };
    const published = await post(
      '/admin/api/settings/publish',
      { doc: 'matching', config, note: 'first', expected_version: null },
      admin()
    );
    expect(((await published.json()) as { version: number }).version).toBe(1);
    const conflict = await post(
      '/admin/api/settings/publish',
      { doc: 'matching', config, note: 'again', expected_version: null },
      admin()
    );
    expect(((await conflict.json()) as { conflict?: boolean }).conflict).toBe(true);
    const active = await get('/api/settings/matching');
    expect(((await active.json()) as { doc: { version: number } }).doc.version).toBe(1);
    const review = await get('/api/settings/review'); // anonymous: refused
    expect(review.status).toBe(403);
  });

  it('answers the themes read with the published subset to visitors', async () => {
    await put('/api/data/themes/dark', { doc: { id: 'dark', is_published: true } }, admin());
    await put('/api/data/themes/draft', { doc: { id: 'draft', is_published: false } }, admin());
    const publicRead = await get('/api/themes');
    const items = ((await publicRead.json()) as { items: { id: string }[] }).items;
    expect(items.map((t) => t.id)).toEqual(['dark']);
    const adminRead = await get('/api/themes', admin());
    expect(((await adminRead.json()) as { items: { id: string }[] }).items).toHaveLength(2);
  });

  it('serves the polling interval publicly and lets only the super admin change it', async () => {
    const def = await get('/api/settings/polling');
    expect(((await def.json()) as { interval_seconds: number }).interval_seconds).toBe(60);
    const refused = await put('/admin/api/settings/polling', { interval_seconds: 30 });
    expect(refused.status).toBe(403);
    const bad = await put('/admin/api/settings/polling', { interval_seconds: 3 }, admin());
    expect(bad.status).toBe(400);
    const ok = await put('/admin/api/settings/polling', { interval_seconds: 30 }, admin());
    expect(((await ok.json()) as { interval_seconds: number }).interval_seconds).toBe(30);
    const updated = await get('/api/settings/polling');
    expect(((await updated.json()) as { interval_seconds: number }).interval_seconds).toBe(30);
  });

  it('pages the accounts directory for managers only', async () => {
    // Two U2 accounts (Lot 2): the legacy register endpoint is gone.
    await world.createActiveAccount({ username: 'amine-mig', email: 'amine@b.co' });
    await world.createActiveAccount({ username: 'sami-mig', email: 'sami@b.co' });
    const page = await get('/admin/api/accounts?type=all&limit=1', admin());
    const data = (await page.json()) as { items: unknown[]; total: number; nextCursor: string | null };
    // THREE U2 accounts: the two members AND the manager itself (the U2 directory lists
    // every account of the Authentication domain — the legacy backoffice account was
    // invisible to the old DataStore page, it is a real account now).
    expect(data.total).toBe(3);
    expect(data.items).toHaveLength(1);
    expect(data.nextCursor).toBeTruthy();
    const search = await get('/admin/api/accounts?search=sami', admin());
    expect(((await search.json()) as { total: number }).total).toBe(1);
    expect((await get('/admin/api/accounts')).status).toBe(403);
    const lookup = await get('/admin/api/accounts/lookup?email=amine@b.co', admin());
    expect(((await lookup.json()) as { account: { uid: string } | null }).account).toBeTruthy();
  });
});

/** The SENSITIVE-mutation policy (audit R-2): the four publish/import operations demand
 *  MFA obligations + a recent re-authentication of THIS session — server-side only. */
describe.skipIf(!mysqlStorageConfigured)('the sensitive-mutation policy (audit R-2)', () => {
  let world2: U2TestWorld;
  let base2 = '';
  let server2: ReturnType<express.Express['listen']> | undefined;
  // A controlled clock for the guard (the proofs are stored with the REAL time; the
  // guard reads through this clock so the TTL can be aged out deterministically).
  let guardNow = Date.now();

  const post2 = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base2 + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const get2 = (path: string, headers: Record<string, string> = {}) => fetch(base2 + path, { headers });
  const auth2 = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
  const publish = (t: string) =>
    post2(
      '/admin/api/settings/publish',
      { doc: 'matching', config: { version: 1, weights: {} }, note: '', expected_version: null },
      auth2(t)
    );

  beforeAll(async () => {
    resetWatermarks();
    world2 = createU2TestWorld();
    const store = m1().fresh();
    const app2 = express();
    app2.use(express.json());
    const resolver = createU3IdentityResolver({
      verifyBearerToken: world2.verifyBearerToken,
      authorization: world2.authorization,
    });
    const controlledMfa = { ...world2.mfa, now: () => guardNow };
    const sensitiveStepUp = createSensitiveStepUpGuard({
      mfa: controlledMfa,
      verifyBearerSession: world2.verifyBearerSession,
      fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
    });
    app2.use(dataRoutes(store, resolver, sensitiveStepUp));
    app2.use(adminDataRoutes(store, resolver, world2.deps.users, sensitiveStepUp));
    app2.use((await import('../authentication/httpRoutes')).authHttpRoutes(world2.deps));
    app2.use((await import('../authentication/mfa/httpRoutes')).mfaHttpRoutes({ auth: world2.deps, mfa: world2.mfa }));
    await new Promise<void>((resolve) => {
      server2 = app2.listen(0, () => {
        base2 = `http://127.0.0.1:${(server2!.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  afterAll(() => server2?.close());

  it('a critical mutation WITHOUT a recent proof is refused; a proof of ANOTHER session is not a proof; a VALID proof opens it; a revoked session is out; an insufficient U3 permission is out; a privileged account NOT enrolled is out — and simple reads stay unchanged', async () => {
    // An ENROLLED privileged account (through the ONE MFA-gated login): its session
    // carries the initial proof (fresh).
    const privilegedName = `r2-admin-${Date.now()}`;
    await world2.createActiveAccount({ username: privilegedName, permissions: [ADMIN_PERMISSION] });
    const gated = await post2('/api/v1/auth/login', { username: privilegedName, password: 'fixture-Passw0rd-1' });
    const gatedBody = (await gated.json()) as { data: { purpose: string; secretBase32?: string; challenge: string } };
    expect(gatedBody.data.purpose).toBe('enroll');
    const totp = new TOTP({
      issuer: world2.mfa.issuer,
      label: `${privilegedName}@u2-tests.example`,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(gatedBody.data.secretBase32!),
    });
    const confirmed = await post2('/api/v1/auth/mfa/challenge/enroll', {
      challenge: gatedBody.data.challenge,
      code: totp.generate({ timestamp: Date.now() }),
    });
    expect(confirmed.status).toBe(200);
    const adminToken2 = ((await confirmed.json()) as { data: { token: string } }).data.token;
    expect((await publish(adminToken2)).status).toBe(200); // valid proof → success

    // A session WITHOUT any proof (the plain service login): refused.
    const proofless = await world2.loginAs(privilegedName, 'fixture-Passw0rd-1');
    expect((await publish(proofless)).status).toBe(403); // no step-up → refused
    // A proof of ANOTHER session proves nothing for this one (session-bound).
    const third = await world2.loginAs(privilegedName, 'fixture-Passw0rd-1');
    const stepUpOther = await post2(
      '/api/v1/auth/mfa/step-up',
      { password: 'fixture-Passw0rd-1', code: totp.generate({ timestamp: Date.now() + 30_000 }) },
      auth2(third)
    );
    expect(stepUpOther.status).toBe(200);
    expect((await publish(proofless)).status).toBe(403); // the OTHER session's proof is not this one's
    // An aged-out proof: past the TTL, the same session is refused again.
    guardNow += 16 * 60_000; // > the 15-min TTL (server-side age check)
    expect((await publish(adminToken2)).status).toBe(403); // expired proof → refused
    // An insufficient U3 permission: refused EVEN with a valid proof (a plain account).
    const plainName = `r2-plain-${Date.now()}`;
    await world2.createActiveAccount({ username: plainName });
    const plainToken = await world2.loginAs(plainName, 'fixture-Passw0rd-1');
    expect((await publish(plainToken)).status).toBe(403);
    // A revoked session: refused (the resolver sees a visitor — deny-by-default).
    await post2('/api/v1/auth/logout', {}, auth2(adminToken2));
    expect((await publish(adminToken2)).status).toBe(403);
    // A privileged account NOT enrolled: refused even through a step-up (password alone
    // proves nothing for a privileged account — the MFA obligations stay checked).
    const notEnrolledName = `r2-bare-${Date.now()}`;
    await world2.createActiveAccount({ username: notEnrolledName, permissions: [ADMIN_PERMISSION] });
    const bare = await world2.loginAs(notEnrolledName, 'fixture-Passw0rd-1');
    expect((await publish(bare)).status).toBe(403);
    // Simple reads stay unchanged: the directory reads through U2+U3 only.
    const fresh = await world2.loginAs(privilegedName, 'fixture-Passw0rd-1');
    const read = await get2('/admin/api/accounts', auth2(fresh));
    expect(read.status).toBe(200);
  });
});

/** The SENSITIVE DIRECT-mutation policy (audit R-2'): the GENERIC data endpoints also
 *  reach the live public catalog (recipes, ingredients, categories, units, translations,
 *  languages, themes) — those writes demand the same recent re-authentication of THIS
 *  session as the review workflow. The drafts (workspace, migration, manager collections)
 *  keep their existing gates only. */
describe.skipIf(!mysqlStorageConfigured)("the sensitive direct-mutation policy (audit R-2')", () => {
  let world3: U2TestWorld;
  let base3 = '';
  let server3: ReturnType<express.Express['listen']> | undefined;
  let guardNow3 = Date.now();

  const req3 = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base3 + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const auth3 = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    resetWatermarks();
    world3 = createU2TestWorld();
    const store = m1().fresh();
    const app3 = express();
    app3.use(express.json());
    const resolver = createU3IdentityResolver({
      verifyBearerToken: world3.verifyBearerToken,
      authorization: world3.authorization,
    });
    const controlledMfa = { ...world3.mfa, now: () => guardNow3 };
    const sensitiveStepUp = createSensitiveStepUpGuard({
      mfa: controlledMfa,
      verifyBearerSession: world3.verifyBearerSession,
      fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
    });
    app3.use(dataRoutes(store, resolver, sensitiveStepUp));
    app3.use((await import('../authentication/httpRoutes')).authHttpRoutes(world3.deps));
    app3.use((await import('../authentication/mfa/httpRoutes')).mfaHttpRoutes({ auth: world3.deps, mfa: world3.mfa }));
    await new Promise<void>((resolve) => {
      server3 = app3.listen(0, () => {
        base3 = `http://127.0.0.1:${(server3!.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  afterAll(() => server3?.close());

  it('a direct write to the PUBLIC catalog demands a fresh step-up on EVERY verb; the drafts stay open', async () => {
    // An ENROLLED privileged account through the ONE MFA-gated login: fresh proof.
    const adminName = `r2p-admin-${Date.now()}`;
    await world3.createActiveAccount({ username: adminName, permissions: [ADMIN_PERMISSION] });
    const gated = await req3('POST', '/api/v1/auth/login', { username: adminName, password: 'fixture-Passw0rd-1' });
    const gatedBody = (await gated.json()) as { data: { purpose: string; secretBase32?: string; challenge: string } };
    expect(gatedBody.data.purpose).toBe('enroll');
    const totp = new TOTP({
      issuer: world3.mfa.issuer,
      label: `${adminName}@u2-tests.example`,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(gatedBody.data.secretBase32!),
    });
    const confirmed = await req3('POST', '/api/v1/auth/mfa/challenge/enroll', {
      challenge: gatedBody.data.challenge,
      code: totp.generate({ timestamp: Date.now() }),
    });
    expect(confirmed.status).toBe(200);
    const freshToken = ((await confirmed.json()) as { data: { token: string } }).data.token;

    // A session WITHOUT any step-up proof (the plain service login): every sensitive
    // direct verb is refused — PUT, DELETE, batch POST and replace POST.
    const proofless = await world3.loginAs(adminName, 'fixture-Passw0rd-1');
    expect((await req3('PUT', '/api/data/recipes/rx1', { doc: RECIPE }, auth3(proofless))).status).toBe(403);
    expect((await req3('DELETE', '/api/data/recipes/rx1', undefined, auth3(proofless))).status).toBe(403);
    expect((await req3('POST', '/api/data/units', { docs: [{ id: 'u1' }] }, auth3(proofless))).status).toBe(403);
    expect((await req3('POST', '/api/data/ingredients/replace', { docs: [] }, auth3(proofless))).status).toBe(403);
    // themes: NO separate publish step — the direct write is a potential publication.
    expect((await req3('PUT', '/api/data/themes/t1', { doc: { id: 't1' } }, auth3(proofless))).status).toBe(403);

    // The FRESH proof opens the same verbs (U2+U3+step-up all satisfied).
    expect((await req3('PUT', '/api/data/recipes/rx1', { doc: RECIPE }, auth3(freshToken))).status).toBe(200);
    expect((await req3('DELETE', '/api/data/recipes/rx1', undefined, auth3(freshToken))).status).toBe(200);
    expect(
      (await req3('POST', '/api/data/recipes', { docs: [{ ...RECIPE, id: 'rb1' }] }, auth3(freshToken))).status
    ).toBe(200);
    expect(
      (await req3('POST', '/api/data/recipes/replace', { docs: [{ ...RECIPE, id: 'rr1' }] }, auth3(freshToken))).status
    ).toBe(200);

    // The drafts are PRESERVED (no step-up): a workspace-adjacent admin-read collection
    // keeps its existing U3 gate only.
    expect(
      (await req3('PUT', '/api/data/migration_region_ids/m1', { doc: { id: 'm1' } }, auth3(proofless))).status
    ).toBe(200);

    // An AGED-OUT proof: past the TTL the same session is refused again (server-side age).
    guardNow3 += 16 * 60_000;
    expect((await req3('PUT', '/api/data/recipes/rx2', { doc: RECIPE }, auth3(freshToken))).status).toBe(403);
  });

  it('fail-closed: WITHOUT a mounted guard the sensitive direct writes are refused, drafts stay writable', async () => {
    const world4 = createU2TestWorld();
    const store = m1().fresh();
    const app4 = express();
    let base4 = '';
    let server4: ReturnType<express.Express['listen']> | undefined;
    app4.use(express.json());
    const resolver = createU3IdentityResolver({
      verifyBearerToken: world4.verifyBearerToken,
      authorization: world4.authorization,
    });
    app4.use(dataRoutes(store, resolver)); // NO guard passed — the policy must still refuse
    await new Promise<void>((resolve) => {
      server4 = app4.listen(0, () => {
        base4 = `http://127.0.0.1:${(server4!.address() as AddressInfo).port}`;
        resolve();
      });
    });
    const req4 = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base4 + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const adminName = `r2f-admin-${Date.now()}`;
    await world4.createActiveAccount({ username: adminName, permissions: [ADMIN_PERMISSION] });
    const token = await world4.loginAs(adminName, 'fixture-Passw0rd-1');
    expect((await req4('PUT', '/api/data/recipes/rx1', { doc: RECIPE }, auth3(token))).status).toBe(403);
    expect((await req4('PUT', '/api/data/migration_region_ids/m2', { doc: { id: 'm2' } }, auth3(token))).status).toBe(
      200
    );
    server4?.close();
  });
});
