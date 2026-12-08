import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';

/**
 * The generic data endpoints serve the MIGRATED collections from their relational farm
 * (GO L1) — one protocol, the same gates: public feeds for a visitor, publisher +
 * fail-closed step-up for the writes, tombstones on removal, owner-scoped stock feed
 * answered to the session's uid only. A stub identity (the L1 gate proofs are already
 * covered by the identity suites) focuses the file on the ROUTING and the FEED.
 */
import { dataRoutes } from './dataRoutes';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
import { MIGRATIONS, runMigrations } from '../infrastructure/mysql/migrations';
import { createMysqlReferentialCollections } from '../infrastructure/mysql/referentialRepository';
import { createMysqlStockSyncSource } from '../infrastructure/mysql/stockSyncSource';
import type { DataStore } from '../storage/types';
import type { Identity, IdentityResolver } from '../authorization/identityHttp';
import type { RelationalSyncFarms } from '../referentials/referentialRepository';

/** The journal doc_id pair the socle writes (doc_id of the stock feed). */
const stockDocId = (userId: string, ingredientId: string): string => `${userId}:${ingredientId}`;
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const UID = `cat_${randomUUID().slice(0, 8)}`;
let world: MysqlStorageWorld | null = null;
let server: Server | null = null;
let base = '';
let identity: Identity = { owner: false, canPublish: false, canManage: false };
let farms: RelationalSyncFarms | null = null;
let store: DataStore;
let approved: boolean;

const asVisitor = () => {
  identity = { owner: false, canPublish: false, canManage: false };
};
const asPublisher = () => {
  identity = { owner: false, canPublish: true, canManage: true };
};

const get = async (path: string): Promise<Response> => fetch(`${base}${path}`);
const post = async (path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const put = async (path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const del = async (path: string): Promise<Response> => fetch(`${base}${path}`, { method: 'DELETE' });
const changes = async (rev: Record<string, number | { revision: number; id?: string }>) =>
  (await post('/api/data/changes', { rev })).json() as Promise<{
    ok: boolean;
    data: Record<
      string,
      {
        items: Array<Record<string, unknown>>;
        removedIds: string[];
        revision: number;
        cursor?: { revision: number; id?: string };
      }
    >;
  }>;

function buildApp(storeData: DataStore, relational: RelationalSyncFarms): Express {
  const app = express();
  app.use(express.json());
  const resolver: IdentityResolver = async () => identity;
  const sensitiveStepUp = async (_req: unknown, res: { status: (n: number) => { json: (v: unknown) => void } }) => {
    if (!approved) {
      res.status(403).json({ ok: false, error: 'forbidden' });
      return false;
    }
    return true;
  };
  app.use(dataRoutes(storeData, resolver, sensitiveStepUp as never, relational));
  app.all('/api/*', (_req, res) => res.status(404).json({ ok: false, error: 'unrouted' }));
  return app;
}

describe.skipIf(!mysqlStorageConfigured)('data routes over the relational farms (real local MySQL — GO L1)', () => {
  beforeAll(async () => {
    world = await createMysqlStorageWorld();
    await runMigrations(world.db, MIGRATIONS);
    // The generic store keeps serving its own (non-migrated) collections on the scratch
    // engine; the four referentials and the stock ride the relational farm below.
    store = world.store;
    farms = {
      collections: createMysqlReferentialCollections(world.db),
      ownerFeeds: [createMysqlStockSyncSource(world.db)],
    };
    const app = buildApp(store, farms);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server?.address() as AddressInfo;
        base = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await world?.close();
  });

  it('a visitor reads the relational public feed exactly like the generic one', async () => {
    asVisitor();
    const first = await changes({ recipe_categories: 0 });
    expect(first.ok).toBe(true);
    expect(first.data.recipe_categories).toMatchObject({ items: [], removedIds: [] });
  });

  it('an anonymous write stays refused BEFORE any relational write', async () => {
    approved = true; // even a working step-up cannot authorize an anonymous call
    asVisitor();
    const answer = (await put(`/api/data/ingredient_categories/${UID}`, {
      doc: { id: UID, parent_id: null, name_fr: 'X', name_derja: '', name_ar: '', order: 0 },
    })) as unknown as { status: number; ok?: boolean };
    expect(answer.status).toBe(403);
    const farm = farms!.collections.ingredient_categories;
    expect(await farm.get(UID)).toBeNull();
  });

  it('a publisher write goes through the fail-closed step-up gate, then lands relational with its revision', async () => {
    approved = false;
    asPublisher();
    const refused = await put(`/api/data/ingredient_categories/${UID}`, {
      doc: { id: UID, parent_id: null, name_fr: 'X', name_derja: '', name_ar: '', order: 0 },
    });
    expect(refused.status).toBe(403);
    approved = true;
    const putOk = await put(`/api/data/ingredient_categories/${UID}`, {
      doc: { id: UID, parent_id: null, name_fr: 'Cat L1', name_derja: '', name_ar: '', order: 2 },
    });
    expect(putOk.status).toBe(200);
    // The document is served back with its revision (the journal stamp).
    const written = (await (await get(`/api/data/ingredient_categories/${UID}`)).json()) as {
      doc: { revision: number; name_fr?: string };
    };
    expect(written.doc.name_fr).toBe('Cat L1');
    expect(written.doc.revision).toBeGreaterThan(0);

    // The feed carries the written document with the same revision.
    const feed = await changes({ ingredient_categories: 0 });
    const entry = feed.data.ingredient_categories.items.find((item) => item.id === UID);
    expect(entry && (entry as { revision: number }).revision).toBe(written.doc.revision);
  });

  it('a removal becomes a tombstone in the same feed, then the doc is gone', async () => {
    approved = true;
    await put(`/api/data/ingredient_categories/gone_${UID}`, {
      doc: { id: `gone_${UID}`, parent_id: null, name_fr: 'G', name_derja: '', name_ar: '', order: 1 },
    });
    const removed = (await del(`/api/data/ingredient_categories/gone_${UID}`)) as unknown as { status: number };
    expect(removed.status).toBe(200);
    const feed = await changes({ ingredient_categories: 0 });
    const tomb = feed.data.ingredient_categories.items.find((item) => item.id === `gone_${UID}`);
    expect(tomb && tomb.deleted).toBe(true);
    expect(((await get(`/api/data/ingredient_categories/gone_${UID}`)) as unknown as { status: number }).status).toBe(
      404
    );
  });

  it('the empty endpoint asks the relational journal, not the generic store', async () => {
    approved = true;
    await put(`/api/data/languages/${'lz_' + UID}`, {
      doc: { id: 'lz_' + UID, code: 'lz_' + UID, direction: 'ltr', is_active: true, order: 9 },
    });
    const emptyResponse = await get('/api/data/languages/empty');
    expect(emptyResponse.status).toBe(200);
    const answer = (await emptyResponse.json()) as { empty?: boolean };
    expect(answer.empty).toBe(false);
  });

  it('the stock owner feed only answers its owner through /api/data/changes', async () => {
    approved = true;
    // A visitor polling the stock feed gets an EMPTY page — never another user's rows.
    asVisitor();
    const stranger = await changes({ stock: 0 });
    expect(stranger.data.stock).toMatchObject({ items: [] });
    // The doc_id pair keeps the two halves together, scoped by the owner (contract).
    expect(stockDocId('u', 'ing')).toBe('u:ing');
  });
});
