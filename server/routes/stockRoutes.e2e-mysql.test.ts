import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Knex } from 'knex';
import { createMysqlConnection, readMysqlConfig } from '../infrastructure/mysql/connection';
import { createMysqlStockRepository } from '../infrastructure/mysql/stockRepository';
import {
  createMysqlSessionRepository,
  createMysqlSecuritySettingsRepository,
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
} from '../infrastructure/mysql/authenticationRepository';
import { createMysqlUserRepository } from '../infrastructure/mysql/userRepository';
import { seedStockReferentials } from '../infrastructure/mysql/seedReferentials';
import { stockRoutes } from './stockRoutes';
import { createUserSessionHttpBridge } from '../authentication/sessionHttp';
import { login } from '../authentication/service';
import { hashPassword } from '../authentication/security';
import { MIGRATIONS, runMigrations } from '../infrastructure/mysql/migrations';
import { purgeSyncJournalScopes } from '../infrastructure/mysql/syncChanges';
import { FakeMailSender } from '../infrastructure/memory/authenticationStore';

/**
 * The END-TO-END stock journey on the REAL local MySQL (L3 finalization, criterion
 * L3-D.1): a REAL U2 account (registered then logged in through the validated service —
 * opaque session persisted by migration 004) drives the four /api/stock routes through
 * the U2 session HTTP bridge, against the real referentials seeded from the core.
 *
 * FIXTURES (all cleaned in afterAll with a residue assertion): two NON-privileged test
 * accounts (never the real Super Admin — it is never read, written or attached to
 * anything here) and their stock/session/authentication rows. The SEEDED REFERENTIALS
 * are INTENTIONALLY PERSISTENT (that is the peuplement — a second seed run inserts
 * nothing, verified below).
 */

const configured = Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);
const PASSWORD = 'stock-e2e-Passw0rd!';
const STAMP = Date.now();
const aliceUsername = `u-e2e-stock-alice${STAMP}`.slice(0, 32);
const bobUsername = `u-e2e-stock-bob${STAMP}`.slice(0, 32);
const INGREDIENT = 'ing_tomate'; // from the canonical core seed (peuplement durable)
const INGREDIENT_OTHER = 'ing_citron';

let db: Knex;
let base = '';
let aliceToken = '';
let bobToken = '';
const aliceUserId = { value: '' };
const bobUserId = { value: '' };
const servers: ReturnType<express.Express['listen']>[] = [];

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const put = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const del = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { method: 'DELETE', headers });
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  if (!configured) return;
  db = createMysqlConnection(readMysqlConfig());
  await runMigrations(db, MIGRATIONS);
  // The persistent referential peuplement (idempotent — see the criterion D.4 test).
  await seedStockReferentials(db);

  const users = createMysqlUserRepository(db);
  const registration = createMysqlRegistration(db);
  const deps = {
    users,
    authentication: createMysqlAuthenticationRepository(db),
    settings: createMysqlSecuritySettingsRepository(db),
    sessions: createMysqlSessionRepository(db),
    mail: new FakeMailSender(true),
    now: () => Date.now(),
  };

  // Two NON-privileged test accounts (E5 arbitration: temporary, cleaned in afterAll).
  // They are created through the U2 transactional registration composition itself
  // (registerAccount — the validated mechanism, status active so login accepts them).
  const nowIso = new Date();
  const alice = await registration.registerAccount({
    user: {
      userId: '',
      username: aliceUsername,
      email: `u-e2e-stock-alice${STAMP}@example.test`,
      firstName: 'Alice',
      lastName: 'Stock',
      preferredLanguage: 'fr',
      status: 'active',
    },
    passwordPhc: await hashPassword(PASSWORD),
    now: nowIso.getTime(),
  });
  const bob = await registration.registerAccount({
    user: {
      userId: '',
      username: bobUsername,
      email: `u-e2e-stock-bob${STAMP}@example.test`,
      firstName: 'Bob',
      lastName: 'Stock',
      preferredLanguage: 'fr',
      status: 'active',
    },
    passwordPhc: await hashPassword(PASSWORD),
    now: nowIso.getTime(),
  });
  aliceUserId.value = alice.userId;
  bobUserId.value = bob.userId;
  aliceToken = (await login(deps, { username: aliceUsername, password: PASSWORD })).token;
  bobToken = (await login(deps, { username: bobUsername, password: PASSWORD })).token;

  const bridge = createUserSessionHttpBridge({
    users: createMysqlUserRepository(db),
    sessions: createMysqlSessionRepository(db),
    settings: createMysqlSecuritySettingsRepository(db),
  }).verifyBearerToken;

  const app = express();
  app.use(express.json());
  app.use(stockRoutes(createMysqlStockRepository(db), { sessionVerifier: bridge }));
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
    // Teardown of EVERYTHING the journey created (order follows the FKs), then a residue
    // assertion — the only intended survivor is the persistent referential peuplement.
    const ids = [aliceUserId.value, bobUserId.value].filter((id) => id.length > 0);
    await db('stock_entries').whereIn('user_id', ids).del();
    await db('sessions').whereIn('user_id', ids).del();
    await db('authentication').whereIn('user_id', ids).del();
    await db('users').whereIn('user_id', ids).del();
    // The JOURNAL rows of the journey's own writes are fixture residue exactly like the
    // rows above (append-only stream — cleaned through the explicit scope purge helper).
    await purgeSyncJournalScopes(db, 'stock', ids);

    const residues = await db.raw(
      "SELECT (SELECT COUNT(*) FROM stock_entries WHERE user_id LIKE 'u-e2e-stock-%') a," +
        " (SELECT COUNT(*) FROM sessions WHERE user_id LIKE 'u-e2e-stock-%') b," +
        " (SELECT COUNT(*) FROM authentication WHERE user_id LIKE 'u-e2e-stock-%') c," +
        " (SELECT COUNT(*) FROM users WHERE username LIKE 'u-e2e-stock-%') d," +
        " (SELECT COUNT(*) FROM sync_changes WHERE scope LIKE 'u-e2e-stock-%' OR scope LIKE 'u-mx%') e"
    );
    const r = residues[0][0] as { a: number; b: number; c: number; d: number; e: number };
    expect(Number(r.a) + Number(r.b) + Number(r.c) + Number(r.d) + Number(r.e)).toBe(0);
    await db.destroy();
  }
  for (const server of servers) server.close();
});

describe.skipIf(!configured)('stock journey END-TO-END over HTTP with real U2 sessions (real MySQL)', () => {
  it('PUT (quantity + unit) → GET → the owner sees his own row', async () => {
    const res = await put('/api/stock/' + INGREDIENT, { quantity: 2.5, unit_id: 'kg' }, auth(aliceToken));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; entry: { ingredient_id: string; quantity: number } };
    expect(body.ok).toBe(true);
    expect(body.entry.quantity).toBe(2.5);
    const got = await get('/api/stock/' + INGREDIENT, auth(aliceToken));
    expect(got.status).toBe(200);
    expect(((await got.json()) as { entry: { ingredient_id: string } }).entry.ingredient_id).toBe(INGREDIENT);
  });

  it('isolation: the other account sees nothing of it (SOC-9)', async () => {
    const got = await get('/api/stock/' + INGREDIENT, auth(bobToken));
    expect(got.status).toBe(404);
    const list = await get('/api/stock', auth(bobToken));
    expect(((await list.json()) as { entries: unknown[] }).entries).toHaveLength(0);
  });

  it('declared presence only (no quantity, no unit) and the unit-pairing refusals', async () => {
    const presence = await put('/api/stock/' + INGREDIENT_OTHER, {}, auth(aliceToken));
    expect(presence.status).toBe(200);
    expect(
      ((await presence.json()) as { entry: { quantity: number | null; unit_id: string | null } }).entry.quantity
    ).toBeNull();
    expect((await put('/api/stock/' + INGREDIENT_OTHER, { quantity: 1 }, auth(aliceToken))).status).toBe(400); // missing-unit
    expect(
      (await put('/api/stock/' + INGREDIENT_OTHER, { quantity: -1, unit_id: 'kg' }, auth(aliceToken))).status
    ).toBe(400); // invalid-quantity
    expect((await put('/api/stock/' + INGREDIENT_OTHER, { unit_id: 'kg' }, auth(aliceToken))).status).toBe(400); // unexpected-unit
  });

  it('an ingredient OUTSIDE the seeded referential is refused (unknown-ingredient, 400)', async () => {
    const res = await put('/api/stock/ing_not_in_referential', { quantity: 1, unit_id: 'kg' }, auth(aliceToken));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason: string }).reason).toBe('unknown-ingredient');
  });

  it('DELETE is idempotent (204 twice) and the entry is gone', async () => {
    expect((await del('/api/stock/' + INGREDIENT, auth(aliceToken))).status).toBe(204);
    expect((await del('/api/stock/' + INGREDIENT, auth(aliceToken))).status).toBe(204);
    expect((await get('/api/stock/' + INGREDIENT, auth(aliceToken))).status).toBe(404);
  });

  it('an invalid bearer token is refused (401) on every route', async () => {
    expect((await get('/api/stock', auth('not-a-real-token'))).status).toBe(401);
    expect((await put('/api/stock/' + INGREDIENT, {}, auth('not-a-real-token'))).status).toBe(401);
    expect((await del('/api/stock/' + INGREDIENT, auth('not-a-real-token'))).status).toBe(401);
  });

  it('a REVOKED U2 session is refused (401) — the revocation is effective for the stock', async () => {
    const sessions = createMysqlSessionRepository(db);
    const tokenHash = (
      (await db('sessions').where({ user_id: bobUserId.value }).first('token_hash')) as { token_hash: string }
    ).token_hash;
    expect(await sessions.revoke(tokenHash, Date.now())).toBe(true);
    expect((await get('/api/stock', auth(bobToken))).status).toBe(401);
  });

  it('an IDLE-EXPIRED U2 session is refused (401) — the idle window is enforced', async () => {
    // Alice's session: force the idle window in the past, then the bridge must refuse.
    await db('sessions')
      .where({ user_id: aliceUserId.value })
      .update({ expires_at: new Date(Date.now() - 5_000) });
    expect((await get('/api/stock', auth(aliceToken))).status).toBe(401);
  });

  it('the referential seed is IDEMPOTENT: a second run inserts nothing (criterion D.4)', async () => {
    const before = (await db.raw('SELECT COUNT(*) n FROM ingredients'))[0][0] as { n: number };
    const beforeU = (await db.raw('SELECT COUNT(*) n FROM units'))[0][0] as { n: number };
    const report = await seedStockReferentials(db);
    const after = (await db.raw('SELECT COUNT(*) n FROM ingredients'))[0][0] as { n: number };
    const afterU = (await db.raw('SELECT COUNT(*) n FROM units'))[0][0] as { n: number };
    expect(report.ingredientsInserted).toBe(0);
    expect(report.unitsInserted).toBe(0);
    expect(Number(after.n)).toBe(Number(before.n));
    expect(Number(afterU.n)).toBe(Number(beforeU.n));
  });
});
