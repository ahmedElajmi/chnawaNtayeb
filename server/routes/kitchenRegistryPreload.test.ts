import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { kitchenRoutes } from './kitchenRoutes';
import { authRoutes } from '../auth/routes';
import { createMemoryDataStore } from '../storage/memoryDataStore';
import { resetWatermarks } from '../storage/watermark';
import type { DataStore } from '../storage/types';

const COUNTRIES = [
  {
    id: 'TN',
    dial: '+216',
    enabled: true,
    regions: [{ id: 'tunis', name_fr: 'Tunis', name_ar: 'تونس' }],
    postal_digits: 4,
  },
];

const ADMIN_CONFIG = {
  ok: true as const,
  username: 'admin',
  password: 'a-very-long-password',
  secret: 'a-secret-long-enough-for-hmac-tests',
};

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

beforeAll(async () => {
  resetWatermarks();
  const underlying = createMemoryDataStore();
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
  app.use(authRoutes(ADMIN_CONFIG, store, async () => COUNTRIES));
  app.use(kitchenRoutes(ADMIN_CONFIG, store, { syncLimit: 1000 }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(() => {
  server?.close();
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
 *  plus every ingredient get the stock validation may issue. */
const registryReads = (): number => (paged.get('units') ?? 0) + (paged.get('unit_translations') ?? 0);
const ingredientGets = (): number => [...gets.keys()].filter((k) => k.startsWith('ingredients:')).length;

const registryEnvelope = (ingredientId: string, physical: number) => ({
  state: 'active',
  entry: {
    id: `st_fridge_${ingredientId}`,
    ingredient_id: ingredientId,
    location: 'fridge',
    origin: 'manual',
    added_at: '2026-01-01T10:00:00Z',
  },
  version: { physical, counter: 0, device: 'test' },
});

describe('kitchen registry preload (loaded only when a stock validation can happen)', () => {
  let freshToken = '';
  let legacyToken = '';

  it('creates two client accounts to test with', async () => {
    for (const [email, hold] of [
      ['fresh@l4.co', (t: string) => (freshToken = t)],
      ['legacy@l4.co', (t: string) => (legacyToken = t)],
    ] as const) {
      const res = await fetch(base + '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password: 'long-enough-1',
          displayName: 'Test',
          address: { line: '1 rue', region: 'tunis', city: 'Tunis', postalCode: '1000', country: 'TN' },
        }),
      });
      const data = (await res.json()) as { token?: string };
      hold(data.token ?? '');
    }
    expect(freshToken).not.toBe('');
    expect(legacyToken).not.toBe('');
  });

  it('a favorites-only push on a fresh account loads NO registry data', async () => {
    const readsBefore = registryReads() + ingredientGets();
    const res = await put('/api/kitchen', { sections: { favorites: section(['r1']) } }, freshToken);
    expect(res.status).toBe(200);
    expect(registryReads() + ingredientGets()).toBe(readsBefore);
  });

  it('a push carrying a stock section loads the registries (unchanged behavior)', async () => {
    const res = await put(
      '/api/kitchen',
      { sections: { stock: section({ st_fridge_ing1: registryEnvelope('ing1', 1000) }, 1000) } },
      freshToken
    );
    expect(res.status).toBe(200);
    expect(registryReads()).toBeGreaterThanOrEqual(1);
    expect(ingredientGets()).toBeGreaterThanOrEqual(1);
  });

  it('a push with a legacy fridge section loads the registries (candidates to validate)', async () => {
    const res = await put(
      '/api/kitchen',
      {
        sections: {
          fridge: section({ added: { ing2: { physical: 2000, counter: 0, device: 'test' } }, removed: {} }, 2000),
        },
      },
      freshToken
    );
    expect(res.status).toBe(200);
    expect(registryReads()).toBeGreaterThanOrEqual(1);
  });

  it('an account with stored legacy cards keeps converting them on any push (validation stays available)', async () => {
    // Give the second account stored legacy cards first (their own push reads the registries)
    await put(
      '/api/kitchen',
      {
        sections: {
          fridge: section({ added: { ing1: { physical: 1000, counter: 0, device: 'test' } }, removed: {} }, 1000),
        },
      },
      legacyToken
    );
    // A favorites-only push on THIS account still converts the stored legacy cards into
    // stock candidates inside the merge: the push must SUCCEED (the registries were
    // available when the validation needed them — warm cache or fresh read) and the
    // document must now carry the stock section the conversion created
    const res = await put('/api/kitchen', { sections: { favorites: section(['r3']) } }, legacyToken);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { doc?: { sections?: Record<string, { value?: unknown }> } };
    const stock = (data.doc?.sections?.stock?.value ?? {}) as Record<string, unknown>;
    expect(Object.keys(stock)).toContain('st_fridge_ing1');
  });
});
