import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { stockRoutes } from './stockRoutes';
import { createMemoryStockRepository } from '../infrastructure/memory/stockRepository';
import {
  createMemoryAuthStore,
  createMemorySessions,
} from '../infrastructure/memory/authenticationStore';
import { createMemoryUserRepository } from '../infrastructure/memory/userRepository';
import { createUserSessionHttpBridge } from '../authentication/sessionHttp';
import { generateOpaqueToken, sha256Hex } from '../authentication/security';
import { DEFAULT_SECURITY_SETTINGS } from '@/core/authentication';

/**
 * HTTP contract of the stock socle (Étape B, § 8 of the evolution doc), run over the
 * memory reference adapter: the four routes, the payload shapes (declared presence vs
 * known quantity), the stable error codes, the owner isolation (SOC-9 — the payload never
 * designates an owner), the guest refusal, the idempotent DELETE (T-4) and the no-op PUT
 * (T-5, observable through the memory adapter's updated_at stability).
 */

/**
 * The U2 OPAQUE session bridge on the MEMORY reference: the tokens are real U2 opaque
 * tokens (their SHA-256 lives in the memory session store) — the legacy HMAC is never
 * involved. The owner of each session is the fixture user id (SOC-9).
 */
const SESSION_SETTINGS = { ...DEFAULT_SECURITY_SETTINGS, sessionInactivityMinutes: 60, sessionAbsoluteHours: 24 } as never;
const stockSessionStore = createMemoryAuthStore();
const stockUsers = createMemoryUserRepository();
const stockVerifier = createUserSessionHttpBridge({
  users: stockUsers,
  sessions: createMemorySessions(stockSessionStore),
  settings: { get: async () => SESSION_SETTINGS, save: async () => undefined },
}).verifyBearerToken;

/** Creates the ACTIVE owner account (the unified bridge checks the account status). */
const ownerAccount = async (userId: string, username: string): Promise<void> => {
  await stockUsers.create({
    username,
    email: `${username}@stock-tests.example`,
    firstName: 'Stock',
    lastName: 'Fixture',
    preferredLanguage: 'fr',
    status: 'active',
    userId,
  });
};

/** Seeds one U2 opaque session for the given owner id and returns its bearer token. */
const sessionTokenFor = (userId: string): string => {
  const token = generateOpaqueToken();
  stockSessionStore.sessions.set(sha256Hex(token), {
    tokenHash: sha256Hex(token),
    userId,
    rememberMe: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    absoluteExpiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  } as never);
  return token;
};

const UNIT = 'UNT_00000000000000000001';

let base = '';
let limitedBase = '';
let noRepoBase = '';

let aliceToken = '';
let bobToken = '';
let guestToken = '';

const servers: ReturnType<express.Express['listen']>[] = [];

beforeAll(async () => {
  const repository = createMemoryStockRepository({
    ingredientIds: new Set(['ing_tomate', 'ing_citron']),
    unitIds: new Set([UNIT]),
  });

  const main = express();
  main.use(express.json());
  main.use(stockRoutes(repository, { sessionVerifier: stockVerifier, stockLimit: 1000 }));
  main.use(stockRoutes(null, { sessionVerifier: stockVerifier })); // no repository wired → storage_unavailable
  await listen(main, (port) => (base = `http://127.0.0.1:${port}`));

  // A dedicated mount for the rate-limit probe: its own router instance with a limit of 2.
  const limited = express();
  limited.use(express.json());
  limited.use('/limited', stockRoutes(repository, { sessionVerifier: stockVerifier, stockLimit: 2 }));
  await listen(limited, (port) => (limitedBase = `http://127.0.0.1:${port}/limited`));

  // A dedicated app without a wired repository: every route degrades to 503.
  const noRepo = express();
  noRepo.use(express.json());
  noRepo.use(stockRoutes(null, { sessionVerifier: stockVerifier }));
  await listen(noRepo, (port) => (noRepoBase = `http://127.0.0.1:${port}`));

  // U2 opaque sessions for the two fixture owners (accounts created ACTIVE — the
  // unified bridge checks the account status); the guest token is a FOREIGN token
  // (guests have NO U2 account): the bridge must refuse it like any unknown token.
  await ownerAccount('u-alice', 'alice-stock-fixture');
  await ownerAccount('u-bob', 'bob-stock-fixture');
  aliceToken = sessionTokenFor('u-alice');
  bobToken = sessionTokenFor('u-bob');
  guestToken = generateOpaqueToken(); // an opaque token with NO session behind it
});

async function listen(app: express.Express, setBase: (port: number) => void): Promise<void> {
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      servers.push(server);
      setBase((server.address() as AddressInfo).port);
      resolve();
    });
  });
}

afterAll(() => {
  for (const server of servers) server.close();
});

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const put = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const del = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { method: 'DELETE', headers });

const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

describe('stock routes over HTTP', () => {
  it('refuses an anonymous caller and a guest (401) on every route', async () => {
    expect((await get('/api/stock')).status).toBe(401);
    expect((await get('/api/stock/ing_tomate')).status).toBe(401);
    expect((await put('/api/stock/ing_tomate', {})).status).toBe(401);
    expect((await del('/api/stock/ing_tomate')).status).toBe(401);
    const guestHeaders = auth(guestToken);
    expect((await get('/api/stock', guestHeaders)).status).toBe(401);
    expect((await put('/api/stock/ing_tomate', {}, guestHeaders)).status).toBe(401);
    expect((await del('/api/stock/ing_tomate', guestHeaders)).status).toBe(401);
  });

  it('GET on an empty stock answers an empty list', async () => {
    const res = await get('/api/stock', auth(aliceToken));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, entries: [] });
  });

  it('PUT defines the final state: declared presence first', async () => {
    const res = await put('/api/stock/ing_tomate', {}, auth(aliceToken));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; entry: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(body.entry).toEqual({
      ingredient_id: 'ing_tomate',
      quantity: null,
      unit_id: null,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
  });

  it('the equivalent presence form {quantity:null, unit_id:null} is a no-op: updated_at preserved', async () => {
    const before = (await (await get('/api/stock/ing_tomate', auth(aliceToken))).json()) as {
      entry: { updated_at: string };
    };
    const res = await put('/api/stock/ing_tomate', { quantity: null, unit_id: null }, auth(aliceToken));
    expect(res.status).toBe(200);
    const after = (await (await get('/api/stock/ing_tomate', auth(aliceToken))).json()) as {
      entry: { updated_at: string };
    };
    expect(after.entry.updated_at).toBe(before.entry.updated_at);
  });

  it('PUT with a known quantity replaces the state (never adds)', async () => {
    const res = await put('/api/stock/ing_tomate', { quantity: 3, unit_id: UNIT }, auth(aliceToken));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entry: { quantity: number; unit_id: string } };
    expect(body.entry.quantity).toBe(3);
    expect(body.entry.unit_id).toBe(UNIT);
  });

  it('a repeated identical PUT is a no-op (updated_at preserved)', async () => {
    const before = (await (await get('/api/stock/ing_tomate', auth(aliceToken))).json()) as {
      entry: { updated_at: string };
    };
    const res = await put('/api/stock/ing_tomate', { quantity: 3, unit_id: UNIT }, auth(aliceToken));
    expect(res.status).toBe(200);
    const after = (await (await get('/api/stock/ing_tomate', auth(aliceToken))).json()) as {
      entry: { updated_at: string };
    };
    expect(after.entry.updated_at).toBe(before.entry.updated_at);
  });

  it('invalid payloads answer 400 with the stable reason code', async () => {
    const check = async (body: unknown, reason: string): Promise<void> => {
      const res = await put('/api/stock/ing_tomate', body, auth(aliceToken));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'invalid-input', reason });
    };
    await check({ quantity: 0, unit_id: UNIT }, 'invalid-quantity');
    await check({ quantity: -2, unit_id: UNIT }, 'invalid-quantity');
    await check({ quantity: 1_000_001, unit_id: UNIT }, 'invalid-quantity');
    await check({ quantity: '3', unit_id: UNIT }, 'invalid-quantity');
    await check({ quantity: 3 }, 'missing-unit');
    await check({ unit_id: UNIT }, 'unexpected-unit');
    await check({ quantity: null, unit_id: UNIT }, 'unexpected-unit');
    await check({ quantity: 3, unit_id: '' }, 'invalid-unit');
    await check({ quantity: 3, unit_id: ' x' }, 'invalid-unit');
  });

  it('an invalid ingredient id answers 400 (structural bound, VARCHAR(64))', async () => {
    for (const id of ['spa ce', 'a/b', 'a\\b', ' '.repeat(5), 'x'.repeat(65)]) {
      const res = await put(`/api/stock/${encodeURIComponent(id)}`, {}, auth(aliceToken));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'invalid-input', reason: 'invalid-ingredient-id' });
    }
  });

  it('a missing body means declared presence (§ 8.3)', async () => {
    const res = await fetch(base + '/api/stock/ing_tomate', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(res.status).toBe(200);
  });

  it('unknown ingredient and unknown unit are refused by the referentials (400)', async () => {
    const unknownIngredient = await put('/api/stock/ing_inconnu', { quantity: 2, unit_id: UNIT }, auth(aliceToken));
    expect(unknownIngredient.status).toBe(400);
    expect(await unknownIngredient.json()).toEqual({ ok: false, error: 'invalid-input', reason: 'unknown-ingredient' });
    const unknownUnit = await put(
      '/api/stock/ing_tomate',
      { quantity: 2, unit_id: 'UNT_99999999999999999999' },
      auth(aliceToken)
    );
    expect(await unknownUnit.json()).toEqual({ ok: false, error: 'invalid-input', reason: 'unknown-unit' });
  });

  it('GET of an absent ingredient answers 404', async () => {
    const res = await get('/api/stock/ing_citron', auth(aliceToken));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'not-found' });
  });

  it('isolation (SOC-9): alice never sees or touches bob stock, and the payload never designates an owner', async () => {
    await put('/api/stock/ing_citron', { quantity: 5, unit_id: UNIT }, auth(bobToken));
    const aliceList = (await (await get('/api/stock', auth(aliceToken))).json()) as {
      entries: { ingredient_id: string }[];
    };
    expect(aliceList.entries.map((e) => e.ingredient_id)).toEqual(['ing_tomate']); // no ing_citron
    const aliceGet = await get('/api/stock/ing_citron', auth(aliceToken));
    expect(aliceGet.status).toBe(404);
    // A payload field trying to designate an owner is inert: the owner stays the session's
    const spoofed = await put(
      '/api/stock/ing_citron',
      { user_id: 'u-alice', quantity: 5, unit_id: UNIT },
      auth(bobToken)
    );
    expect(spoofed.status).toBe(200);
    const bobList = (await (await get('/api/stock', auth(bobToken))).json()) as {
      entries: { ingredient_id: string }[];
    };
    expect(bobList.entries.map((e) => e.ingredient_id)).toEqual(['ing_citron']);
    const aliceGetAfter = await get('/api/stock/ing_citron', auth(aliceToken));
    expect(aliceGetAfter.status).toBe(404); // still not alice's
  });

  it('DELETE removes the entry and is idempotent (204 even when absent, T-4)', async () => {
    const first = await del('/api/stock/ing_tomate', auth(aliceToken));
    expect(first.status).toBe(204);
    expect((await get('/api/stock/ing_tomate', auth(aliceToken))).status).toBe(404);
    const again = await del('/api/stock/ing_tomate', auth(aliceToken));
    expect(again.status).toBe(204); // idempotent
  });

  it('a PUT after a DELETE creates a fresh row (state, not history — § 9)', async () => {
    await put('/api/stock/ing_tomate', {}, auth(aliceToken));
    const first = (await (await get('/api/stock/ing_tomate', auth(aliceToken))).json()) as {
      entry: { created_at: string };
    };
    await del('/api/stock/ing_tomate', auth(aliceToken));
    const res = await put('/api/stock/ing_tomate', { quantity: 2, unit_id: UNIT }, auth(aliceToken));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entry: { created_at: string } };
    expect(new Date(body.entry.created_at).getTime()).toBeGreaterThan(new Date(first.entry.created_at).getTime());
  });

  it('without a repository wired, every route answers storage_unavailable (503)', async () => {
    const headers = auth(aliceToken);
    expect((await fetch(noRepoBase + '/api/stock', { headers })).status).toBe(503);
    const write = await fetch(noRepoBase + '/api/stock/ing_tomate', {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(write.status).toBe(503);
    const remove = await fetch(noRepoBase + '/api/stock/ing_tomate', { method: 'DELETE', headers });
    expect(remove.status).toBe(503);
    expect(await (await fetch(noRepoBase + '/api/stock', { headers })).json()).toEqual({
      ok: false,
      error: 'storage_unavailable',
    });
  });

  it('the stock rate limiter stops an abusive client (429)', async () => {
    const first = await fetch(limitedBase + '/api/stock', { headers: auth(aliceToken) });
    expect(first.status).toBe(200);
    const second = await fetch(limitedBase + '/api/stock', { headers: auth(aliceToken) });
    expect(second.status).toBe(200);
    const third = await fetch(limitedBase + '/api/stock', { headers: auth(aliceToken) });
    expect(third.status).toBe(429);
  });
});
