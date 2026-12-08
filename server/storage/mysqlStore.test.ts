import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeDataStore } from './contract';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import type { DataStore } from './types';

/**
 * The MySQL engine proves the whole DataStore contract on the wave-1 reference engine
 * (GO M1): a disposable scratch database per suite, deterministic reset between scenarios,
 * no JSON column — the normalized relational rows of mysqlStore.ts. The harness factory is
 * synchronous by signature, so the reset between scenarios is queued here and awaited by
 * the store's first call (tests of the contract run serially within the file).
 */

let world: MysqlStorageWorld | null = null;

beforeAll(async () => {
  if (!mysqlStorageConfigured) return;
  world = await createMysqlStorageWorld();
});

afterAll(async () => {
  await world?.close();
  world = null;
});

describeDataStore('mysql (scratch database)', () => {
  if (!world) throw new Error('MySQL storage world missing — set MYSQL_* (and MYSQL_ROOT_PASSWORD) in .env');
  const w = world;
  const reset = w.reset();
  const awaitedReset =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>): ((...args: A) => Promise<R>) =>
    (...args: A) =>
      reset.then(() => fn(...args));
  const base = w.store;
  const store: DataStore = {
    changes: awaitedReset(base.changes),
    get: awaitedReset(base.get),
    findFirst: awaitedReset(base.findFirst),
    findWhere: awaitedReset(base.findWhere),
    page: awaitedReset(base.page),
    ids: awaitedReset(base.ids),
    maxRevision: awaitedReset(base.maxRevision),
    put: awaitedReset(base.put),
    remove: awaitedReset(base.remove),
    commit: awaitedReset(base.commit),
    transact: awaitedReset(base.transact),
  };
  return store;
});

describe.skipIf(!mysqlStorageConfigured)('mysqlStore scratch-world discipline', () => {
  it('starts from a dedicated disposable database (never the configured one)', async () => {
    if (!world) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
    const rows = (await world.db.raw('SELECT DATABASE() AS db'))[0] as Array<{ db: string }>;
    expect(rows[0]?.db.startsWith('recipe_project_m1_')).toBe(true);
    expect(rows[0]?.db).not.toBe(process.env.MYSQL_DATABASE);
    expect(rows[0]?.db).toMatch(/^recipe_project_m1_\d+_[0-9a-f-]{8}$/);
  });
});
