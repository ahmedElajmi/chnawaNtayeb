import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { kitchenRoutes } from './kitchenRoutes';
import { createU2TestWorld, type U2TestWorld } from '../testing/u2World';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
import { resetWatermarks } from '../storage/watermark';
import type { DataStore } from '../storage/types';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** A DataStore that records which collections the routes page and get. */
function countingStore(underlying: DataStore) {
  const paged = new Map<string, number>();
  const gets = new Map<string, number>();
  const store: DataStore = {
    ...underlying,
    page: async (name, query) => {
      paged.set(name, (paged.get(name) ?? 0) + 1);
      return underlying.page(name, query);
    },
    get: async (name, id) => {
      gets.set(`${name}:${id}`, (gets.get(`${name}:${id}`) ?? 0) + 1);
      return underlying.get(name, id);
    },
  };
  return { store, paged, gets };
}

let app: express.Express;
let server: ReturnType<express.Express['listen']>;
let base = '';
let store!: DataStore;
let paged!: Map<string, number>;
let gets!: Map<string, number>;

let world: U2TestWorld;
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
  resetWatermarks();
  world = createU2TestWorld();
  const underlying = m1().fresh();
  // The stock validation checks the ingredient references against the catalog: the ids
  // the pushes use are seeded as real ingredients (the registry rules are part of the
  // F1 contract, § 4.5 of the execution dossier).
  for (const id of ['ing1', 'ing2']) {
    await underlying.put('ingredients', id, {
      id,
      name_fr: `Ingrédient ${id}`,
      name_derja: '',
      name_ar: '',
      category: 'vegetables',
      default_purchase_unit_id: 'kg',
      price_min_tnd: 1,
      price_max_tnd: 2,
    });
  }
  const counted = countingStore(underlying);
  store = counted.store;
  paged = counted.paged;
  gets = counted.gets;
  app = express();
  app.use(express.json());
  // (the legacy auth routes are gone — sessions come from the U2 memory world)
  app.use(kitchenRoutes(store, { sessionVerifier: world.verifyBearerToken, syncLimit: 1000 }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  server?.close();
  await mysqlWorld?.close();
  mysqlWorld = null;
});

const put = async (path: string, body: unknown, token: string) =>
  fetch(base + path, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Kitchen-Protocol-Version': '1',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

const section = (value: unknown, updated_at = 1000) => ({ value, updated_at });

/** Registry reads: the units page (its legacy and target forms across the transition)
 * plus every ingredient get the stock validation may issue. */
const registryReads = (): number => (paged.get('units') ?? 0) + (paged.get('unit_translations') ?? 0);
const ingredientGets = (): number => [...gets.keys()].filter((k) => k.startsWith('ingredients:')).length;

const registryEnvelope = (ingredientId: string, physical: number) => ({
  state: 'active',
  entry: {
    id: `st_${ingredientId}`,
    ingredient_id: ingredientId,
    origin: 'manual',
    added_at: '2026-01-01T10:00:00Z',
  },
  version: { physical, counter: 0, device: 'test' },
});

describe.skipIf(!mysqlStorageConfigured)(
  'kitchen registry preload (loaded only when a stock validation can happen)',
  () => {
    let token = '';

    it('creates a client account to test with', async () => {
      token = (await world.createActiveAccount({ username: 'preload-mig' })).token;
      expect(token).not.toBe('');
    });

    it('a favorites-only push on a fresh account loads NO registry data', async () => {
      const readsBefore = registryReads() + ingredientGets();
      const res = await put('/api/kitchen', { sections: { favorites: section(['r1']) } }, token);
      expect(res.status).toBe(200);
      expect(registryReads() + ingredientGets()).toBe(readsBefore);
    });

    it('a push carrying a stock section loads the registries (unchanged behavior)', async () => {
      const res = await put(
        '/api/kitchen',
        { sections: { stock: section({ st_ing1: registryEnvelope('ing1', 1000) }, 1000) } },
        token
      );
      expect(res.status).toBe(200);
      expect(registryReads()).toBeGreaterThanOrEqual(1);
      expect(ingredientGets()).toBeGreaterThanOrEqual(1);
    });

    it('a favorites-only push on an account whose stock is stored loads nothing (no conversion anymore)', async () => {
      // The account now holds a stored stock section: without the legacy conversion the
      // merge has no stock candidates to validate, so a favorites-only push reads nothing
      const readsBefore = registryReads() + ingredientGets();
      const res = await put('/api/kitchen', { sections: { favorites: section(['r3']) } }, token);
      expect(res.status).toBe(200);
      expect(registryReads() + ingredientGets()).toBe(readsBefore);
      const data = (await res.json()) as { doc?: { sections?: Record<string, { value?: unknown }> } };
      const stock = (data.doc?.sections?.stock?.value ?? {}) as Record<string, unknown>;
      expect(Object.keys(stock)).toContain('st_ing1'); // the stored stock is untouched
    });
  }
);
