import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
import type { DataStore } from './types';

/**
 * Smoke benchmark of the change-feed pagination (GO M1): a full catch-up over a
 * reference-sized collection must stay linear (no super-linear cost) on the reference
 * engine. Generous wall-clock bounds — this test catches algorithmic drift, not absolute
 * latency (the recorded baseline and the per-engine thresholds live in lot 1.4).
 */
const N = 1000;
const PAGE = 100;
const GENEROUS_MS = 15_000;

let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

async function fullCatchUp(store: DataStore): Promise<number> {
  const started = Date.now();
  let cursor: number | { revision: number; id?: string } = 0;
  let delivered = 0;
  let pages = 0;
  for (;;) {
    const delta = await store.changes('recipes', cursor, PAGE);
    delivered += delta.items.length + delta.removedIds.length;
    pages += 1;
    if (!delta.cursor || !delta.more) break;
    cursor = delta.cursor;
    expect(pages).toBeLessThan(N / PAGE + 10); // linear page count, never a pathological drift
  }
  const elapsed = Date.now() - started;
  expect(elapsed).toBeLessThan(GENEROUS_MS);
  return delivered;
}

describe.skipIf(!mysqlStorageConfigured)('change-feed pagination smoke benchmark', () => {
  beforeAll(async () => {
    if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
  });

  afterAll(async () => {
    await mysqlWorld?.close();
    mysqlWorld = null;
  });

  it('a full catch-up of 1000 documents stays linear (mysql)', async () => {
    const store = m1().fresh(); // a fresh scratch world: the suite owns its database
    // The 1000 sequential writes are the fixture, not the measurement: no 5 s cap.
    for (let i = 1; i <= N; i++) await store.put('recipes', `r${i}`, { name_fr: `Recette ${i}` });
    expect(await fullCatchUp(store)).toBe(N);
  }, 120_000);
});
