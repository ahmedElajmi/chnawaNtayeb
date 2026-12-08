import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  PERMANENT_STOCK_CATEGORIES,
  RESERVED_SYNC_DEVICE,
  compareVersions,
  presenceEntryId,
  type ElementVersion,
  type StockEnvelope,
  type StockSection,
} from '../../src/core/kitchen';
import { kitchenRoutes } from './kitchenRoutes';
import { createU2TestWorld, type U2TestWorld } from '../testing/u2World';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
import { resetWatermarks } from '../storage/watermark';
import type { DataStore } from '../storage/types';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/**
 * Server-side stock section of /api/kitchen (unified model): strict push validation,
 * transactional merge by HLC version (scenarios 3, 4, 7), the reserved device guard
 * (`server`), the registries with a cache-less re-read before any refusal (§ 4.5),
 * the global caps and the tombstone purge.
 */

const v = (physical: number, device = 'd1', counter = 0): ElementVersion => ({ physical, counter, device });

const INGREDIENT_IDS = ['ingA', 'ingB', 'ingC', 'ingD', 'perm1', 'veg1'];
for (let i = 0; i < 620; i++) INGREDIENT_IDS.push(`bulk${i}`);

let app: express.Express;
let server: ReturnType<express.Express['listen']>;
let base = '';
let store: DataStore;

let world: U2TestWorld = createU2TestWorld();
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
  resetWatermarks();
  store = m1().fresh();
  // The registry the stock validation reads: the referenced ingredients must exist —
  // seeded through commit batches (620 sequential round-trips would be the slow path).
  const ingredientDoc = (id: string): Record<string, unknown> => ({
    id,
    name_fr: `Ingrédient ${id}`,
    name_derja: '',
    name_ar: '',
    category: id.startsWith('perm') ? 'canned_pantry' : 'vegetables',
    default_purchase_unit_id: 'pièce',
    price_min_tnd: 1,
    price_max_tnd: 2,
  });
  for (let i = 0; i < INGREDIENT_IDS.length; i += 10) {
    await store.commit(
      INGREDIENT_IDS.slice(i, i + 10).map((id) => ({ name: 'ingredients', id, doc: ingredientDoc(id) }))
    );
  }
  app = express();
  app.use(express.json({ limit: '4mb' })); // 600 envelopes exceed the default body limit
  // (the legacy auth routes are gone — sessions come from the U2 memory world)
  app.use(kitchenRoutes(store, { sessionVerifier: world.verifyBearerToken, syncLimit: 100000 }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
}, 60_000);

afterAll(async () => {
  server?.close();
  await mysqlWorld?.close();
  mysqlWorld = null;
});

const register = async (email: string): Promise<string> =>
  // One fresh U2 account + session (Lot 2 — the legacy register endpoint is gone).
  (await world.createActiveAccount({ username: `f1stock-${email.replace(/[^a-z0-9]/gi, '-').toLowerCase()}` })).token;

type Doc = { sections: Record<string, { value: unknown; updated_at: number } | undefined> };

const putSections = async (token: string, sections: Record<string, unknown>) =>
  fetch(base + '/api/kitchen', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Kitchen-Protocol-Version': '1',
    },
    body: JSON.stringify({ sections }),
  });

const getDoc = async (token: string): Promise<Doc> => {
  const res = await fetch(base + '/api/kitchen', {
    headers: { Authorization: `Bearer ${token}`, 'X-Kitchen-Protocol-Version': '1' },
  });
  const data = (await res.json()) as { doc: Doc | null };
  return data.doc ?? { sections: {} };
};

const stockOf = (doc: Doc): StockSection => (doc.sections.stock?.value ?? {}) as StockSection;

const section = (value: unknown, updated_at: number) => ({ value, updated_at });

/** One ACTIVE presence envelope as a new client pushes it (validated entry). */
const activeStock = (ingredientId: string, version: ElementVersion): StockSection => {
  const key = presenceEntryId(ingredientId);
  return {
    [key]: {
      state: 'active',
      entry: {
        id: key,
        ingredient_id: ingredientId,
        origin: 'manual',
        added_at: new Date(version.physical).toISOString(),
      },
      version,
    },
  };
};

let tokenSeq = 0;
const newAccount = async (): Promise<string> => register(`f1stock${++tokenSeq}@test.tn`);

describe.skipIf(!mysqlStorageConfigured)('the stock section of /api/kitchen (server, unified model)', () => {
  it('a direct stock push stores the canonical envelopes with the deterministic ids', async () => {
    const token = await newAccount();
    const res = await putSections(token, { stock: section(activeStock('ingA', v(1000, 'devA')), 1000) });
    expect(res.status).toBe(200);
    const doc = await getDoc(token);
    const key = presenceEntryId('ingA');
    const stock = stockOf(doc);
    expect((stock[key] as StockEnvelope).state).toBe('active');
    expect((stock[key] as { version: ElementVersion }).version).toEqual(v(1000, 'devA'));
    // The identity invariant: the entry id IS the key
    expect((stock[key] as { entry: { id: string } }).entry.id).toBe(key);
  });

  it('scenarios 3 and 7 — concurrent modifications converge, whatever the push order', async () => {
    const enriched = (ingredientId: string, version: ElementVersion): StockSection => {
      const key = presenceEntryId(ingredientId);
      return {
        [key]: {
          state: 'active',
          entry: {
            id: key,
            ingredient_id: ingredientId,
            quantity: 250,
            unit: 'g',
            note: `v${version.physical}`,
            origin: 'manual',
            added_at: new Date(version.physical).toISOString(),
          },
          version,
        },
      };
    };
    for (const reversed of [false, true]) {
      const token = await newAccount();
      const [first, second] = reversed ? [v(2000, 'devB'), v(1000, 'devA')] : [v(1000, 'devA'), v(2000, 'devB')];
      await putSections(token, { stock: section(enriched('ingA', first), first.physical) });
      await putSections(token, { stock: section(enriched('ingA', second), second.physical) });
      const doc = await getDoc(token);
      const key = presenceEntryId('ingA');
      const winner = stockOf(doc)[key] as { version: ElementVersion; entry: { note: string } };
      expect(compareVersions(winner.version, v(2000, 'devB'))).toBe(0);
      expect(winner.entry.note).toBe('v2000');
    }
  });

  it('scenario 4 — a concurrent delete-vs-modify resolves by HLC; an exact tie = deleted', async () => {
    for (const tie of [false, true]) {
      const token = await newAccount();
      const t0 = Date.now();
      const key = presenceEntryId('ingA');
      // Device A modifies, device B deletes while A was offline
      await putSections(token, { stock: section(activeStock('ingA', v(t0 + 1000, 'devA')), t0 + 1000) });
      const deleteVersion = tie ? v(t0 + 1000, 'devB') : v(t0 + 2000, 'devB');
      await putSections(token, {
        stock: section(
          {
            [key]: {
              state: 'tombstoned',
              stub: { id: key, ingredient_id: 'ingA' },
              version: deleteVersion,
              removed: deleteVersion,
            },
          },
          t0 + 2000
        ),
      });
      const doc = await getDoc(token);
      expect((stockOf(doc)[key] as StockEnvelope).state).toBe('tombstoned');
      // The other issue: a modification NEWER than the deletion survives
      await putSections(token, { stock: section(activeStock('ingA', v(t0 + 3000, 'devA')), t0 + 3000) });
      const after = await getDoc(token);
      expect((stockOf(after)[key] as StockEnvelope).state).toBe('active');
    }
  });

  it('a stock section that would be stamped 0 is stamped with the request clock, and the next push is accepted', async () => {
    const token = await newAccount();
    await putSections(token, { stock: section(activeStock('ingA', v(1000, 'devA')), 1000) });
    const doc = await getDoc(token);
    expect(doc.sections.stock?.updated_at ?? 0).toBeGreaterThan(0); // never 0
    // The next client push — echoing back the section time it adopted — is accepted
    const echoed = await putSections(token, {
      stock: section(stockOf(doc), doc.sections.stock!.updated_at),
    });
    expect(echoed.status).toBe(200);
    expect(stockOf(await getDoc(token))).toEqual(stockOf(doc)); // nothing lost
  });

  it('the reserved device id in a pushed stock section is refused with a 400 and nothing is written', async () => {
    const token = await newAccount();
    await putSections(token, { stock: section(activeStock('ingA', v(1000)), 1000) });
    const before = await getDoc(token);
    const forged = activeStock('ingB', v(2000, RESERVED_SYNC_DEVICE));
    const res = await putSections(token, { stock: section(forged, 2000) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason?: string }).reason).toBe('reserved-device');
    const after = await getDoc(token);
    expect(stockOf(after)).toEqual(stockOf(before)); // nothing written
    // ...and the reserved id cannot sneak in through `removed` either: an ACTIVE envelope
    // carrying a superseded deletion issued by `server` is refused
    const key = presenceEntryId('ingA');
    const forgedRemoved: StockSection = {
      [key]: {
        state: 'active',
        entry: {
          id: key,
          ingredient_id: 'ingA',
          origin: 'manual',
          added_at: new Date(1000).toISOString(),
        },
        version: v(3000),
        removed: v(2000, RESERVED_SYNC_DEVICE),
      },
    };
    const res2 = await putSections(token, { stock: section(forgedRemoved, 3000) });
    expect(res2.status).toBe(400);
  });

  it('the registry rules are applied with the cache-less re-read before any refusal (§ 4.5)', async () => {
    const token = await newAccount();
    // 1. An unknown ingredient refuses the push without writing anything
    const refused = await putSections(token, { stock: section(activeStock('ghost', v(1000)), 1000) });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { reason?: string }).reason).toBe('unknown-ingredient');
    expect(Object.keys(stockOf(await getDoc(token)))).toEqual([]);
    // 2. The ingredient is created AFTER the failed push (within the cache TTL): the
    // cache-less re-read accepts it — a fresh ingredient is never rejected by mistake
    await store.put('ingredients', 'ghost', {
      id: 'ghost',
      name_fr: 'Nouveau',
      name_derja: '',
      name_ar: '',
      category: 'vegetables',
      default_purchase_unit_id: 'pièce',
      price_min_tnd: 1,
      price_max_tnd: 2,
    });
    const accepted = await putSections(token, { stock: section(activeStock('ghost', v(2000)), 2000) });
    expect(accepted.status).toBe(200);
    // 3. A permanent entry outside the E6 categories is refused (real category of the catalog)
    const wrongCategory = await putSections(token, {
      stock: section(
        (() => {
          const key = presenceEntryId('veg1');
          return {
            [key]: {
              state: 'active',
              entry: {
                id: key,
                ingredient_id: 'veg1',
                permanent: true,
                origin: 'manual',
                added_at: new Date(3000).toISOString(),
              },
              version: v(3000),
            },
          } as StockSection;
        })(),
        3000
      ),
    });
    expect(wrongCategory.status).toBe(400);
    expect(((await wrongCategory.json()) as { reason?: string }).reason).toBe('permanent-category');
    // 4. The same permanent entry on an E6 category is accepted
    const key = presenceEntryId('perm1');
    const permanent: StockSection = {
      [key]: {
        state: 'active',
        entry: {
          id: key,
          ingredient_id: 'perm1',
          permanent: true,
          origin: 'manual',
          added_at: new Date(4000).toISOString(),
        },
        version: v(4000),
      },
    };
    const ok = await putSections(token, { stock: section(permanent, 4000) });
    expect(ok.status).toBe(200);
    expect(PERMANENT_STOCK_CATEGORIES).toContain('canned_pantry');
  });

  it('an unknown unit refuses the push, then the cache-less re-read of the registry accepts it', async () => {
    const token = await newAccount();
    const withUnit = (unit: string): StockSection => {
      const key = presenceEntryId('ingA');
      return {
        [key]: {
          state: 'active',
          entry: {
            id: key,
            ingredient_id: 'ingA',
            quantity: 2,
            unit,
            origin: 'manual',
            added_at: new Date(1000).toISOString(),
          },
          version: v(1000),
        },
      };
    };
    const refused = await putSections(token, { stock: section(withUnit('bol'), 1000) });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { reason?: string }).reason).toBe('unknown-unit');
    // A built-in unit is always known (the registry of the core)
    expect((await putSections(token, { stock: section(withUnit('kg'), 2000) })).status).toBe(200);
    // A registry unit added by the super admin is accepted through the cache-less re-read:
    // the TARGET form (strict switch, audit D M2) — the written form « bol » resolves
    // through the unit's LOCALIZED NAME (unit_translations), not a legacy label field.
    const bowlId = 'UNT_01634445288239516286';
    await store.put('units', bowlId, {
      id: bowlId,
      code: 'BOWL',
      dimension_id: null,
      base_factor: null,
      is_active: true,
    });
    await store.put('unit_translations', `TRA_${bowlId}-fr`, {
      id: `TRA_${bowlId}-fr`,
      entity_id: bowlId,
      language: 'fr',
      name: 'bol',
    });
    const accepted = await putSections(token, { stock: section(withUnit('bol'), 3000) });
    expect(accepted.status).toBe(200);
  });

  it('a quantity without its unit (or an invalid envelope) refuses the whole push, nothing partially applied', async () => {
    const token = await newAccount();
    await putSections(token, { stock: section(activeStock('ingA', v(1000)), 1000) });
    // The push carries a valid favorites section AND an invalid stock section: the WHOLE
    // push is refused (a push is never partially applied)
    const badPayload = activeStock('ingB', v(2000));
    const badKey = Object.keys(badPayload)[0];
    (badPayload[badKey] as { entry: { quantity?: number; unit?: string } }).entry.quantity = 3;
    delete (badPayload[badKey] as { entry: { unit?: string } }).entry.unit;
    const res = await putSections(token, {
      favorites: section(['r1'], 2000),
      stock: section(badPayload, 2000),
    });
    expect(res.status).toBe(400);
    const after = await getDoc(token);
    expect(after.sections.favorites).toBeUndefined(); // nothing of the push landed
    expect(Object.keys(stockOf(after))).toEqual([presenceEntryId('ingA')]);
    // An entry id contradicting its key is refused (identity invariant)
    const forged = activeStock('ingB', v(3000));
    const forgedKey = Object.keys(forged)[0];
    (forged[forgedKey] as { entry: { id: string } }).entry.id = 'st_other';
    expect((await putSections(token, { stock: section(forged, 3000) })).status).toBe(400);
  });

  it('the GLOBAL caps are applied on the merged stock (explicit refusal, never a truncation)', async () => {
    const token = await newAccount();
    const payload = (ids: string[]): Record<string, unknown> => {
      const stock: StockSection = {};
      for (const id of ids) Object.assign(stock, activeStock(id, v(1000 + ids.indexOf(id), 'bulk')));
      return { stock: section(stock, 1000) };
    };
    const bulk = INGREDIENT_IDS.filter((id) => id.startsWith('bulk'));
    const first = await putSections(token, payload(bulk.slice(0, 600)));
    expect(first.status).toBe(200);
    // 600 stored + 20 different incoming = 620 active entries: over the global cap, refused
    const second = await putSections(token, payload(bulk.slice(600, 620)));
    expect(second.status).toBe(400);
    expect(((await second.json()) as { reason?: string }).reason).toBe('stock-caps');
    const doc = await getDoc(token);
    expect(Object.keys(stockOf(doc))).toHaveLength(600); // the stored section is intact
  });

  it('the stock tombstones are purged beyond the retention window', async () => {
    const token = await newAccount();
    const key = presenceEntryId('ingA');
    const retention = 90 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    // The entry is added BEFORE the deletion (the tombstone is newer) and both are stale
    await putSections(token, { stock: section(activeStock('ingA', v(now - retention - 5000, 'd1')), now) });
    const stale: StockSection = {
      [key]: {
        state: 'tombstoned',
        stub: { id: key, ingredient_id: 'ingA' },
        version: v(now - retention - 1, 'd1'),
        removed: v(now - retention - 1, 'd1'),
      },
    };
    const res = await putSections(token, { stock: section(stale, now) });
    expect(res.status).toBe(200);
    expect(stockOf(await getDoc(token))[key]).toBeUndefined(); // purged during the merge
  });
});
