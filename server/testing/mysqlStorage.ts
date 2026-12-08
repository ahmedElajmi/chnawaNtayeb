import knex, { type Knex } from 'knex';
import { createMysqlConnection, readMysqlConfig } from '../infrastructure/mysql/connection';
import { createMysqlStore, ensureMysqlStorageSchema, resetMysqlStorageTables } from '../storage/mysqlStore';
import type { DataStore } from '../storage/types';
import { randomUUID } from 'node:crypto';

/**
 * A disposable MySQL world for the storage-family suites (GO M1): one scratch database per
 * suite (`recipe_project_m1_<pid>_<run>`), provisioned by root with the same discipline as
 * the last-admin guard (the app identity gets its rights INSIDE the probe only — schema and
 * cleanup traffic is root's, fixture traffic is the application identity's), and dropped at
 * teardown. `reset()` wipes the four engine tables and reseeds the sequences between
 * scenarios — deterministic without a DDL round trip. Suites needing two genuine racing
 * pools open their second pool over the same scratch database (`database`).
 */

const PREFIX = 'recipe_project_m1_';

export interface MysqlStorageWorld {
  db: Knex;
  store: DataStore;
  /** The scratch database name (a second pool opens a connection over it). */
  database: string;
  /** Truncates the engine tables + reseeds the sequences (between scenarios of a suite). */
  reset(): Promise<void>;
  /** A fresh-looking store: its first call awaits the queued reset of the world — the
   * drop-in replacement for a whole new memory store inside a test or a beforeEach. */
  fresh(): DataStore;
  /** Drops the scratch database and closes the provisioning + default connections. */
  close(): Promise<void>;
}

/** Wraps every store call behind the awaited reset: tests stay serial per file, so the
 * queued wipe always completes before the scenario's first statement hits the tables. */
const awaitingReset = (reset: Promise<void>, base: DataStore): DataStore => {
  const wrap =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>): ((...args: A) => Promise<R>) =>
    (...args: A) =>
      reset.then(() => fn(...args));
  return {
    changes: wrap(base.changes),
    get: wrap(base.get),
    findFirst: wrap(base.findFirst),
    findWhere: wrap(base.findWhere),
    page: wrap(base.page),
    ids: wrap(base.ids),
    maxRevision: wrap(base.maxRevision),
    put: wrap(base.put),
    remove: wrap(base.remove),
    commit: wrap(base.commit),
    transact: wrap(base.transact),
  };
};

const rootConnection = () => ({
  client: 'mysql2' as const,
  // The provisioning connection carries ONE statement at a time: a tiny pool keeps the
  // parallel-suite footprint low (idle root connections are pure waste).
  pool: { min: 0, max: 1 },
  connection: {
    host: (process.env.MYSQL_HOST ?? '127.0.0.1').trim(),
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: 'root',
    password: process.env.MYSQL_ROOT_PASSWORD ?? '',
    charset: 'utf8mb4',
    timezone: 'Z',
    ...(process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL?.trim() === 'true' ? { allowPublicKeyRetrieval: true } : {}),
  },
});

/** Sweeps scratch databases a crashed task left behind: a database is stale when its owner
 * PID no longer exists (parallel workers of the SAME run stay untouched — their PIDs live).
 * Best effort: an occupied or vanished database never blocks a suite. */
const sweepStaleProbeDatabases = async (root: Knex): Promise<void> => {
  if (process.platform === 'win32') return; // the /proc alive-check is Unix-only
  try {
    const rows = (
      await root.raw('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE ?', [`${PREFIX}%`])
    )[0] as Array<{ SCHEMA_NAME: string }>;
    for (const { SCHEMA_NAME } of rows) {
      const owner = Number(SCHEMA_NAME.slice(PREFIX.length).split('_')[0]);
      let alive = false;
      try {
        alive = owner > 0 && (await import('node:fs')).existsSync(`/proc/${owner}`);
      } catch {
        alive = false;
      }
      if (!alive) await root.raw(`DROP DATABASE \`${SCHEMA_NAME.replaceAll('`', '')}\``);
    }
  } catch {
    // best effort
  }
};

export const mysqlStorageConfigured = !!(
  process.env.MYSQL_USER &&
  process.env.MYSQL_DATABASE &&
  process.env.MYSQL_ROOT_PASSWORD
);

export async function createMysqlStorageWorld(): Promise<MysqlStorageWorld> {
  const config = readMysqlConfig();
  const database = `${PREFIX}${process.pid}_${randomUUID().slice(0, 8)}`;
  const root = knex(rootConnection());
  await sweepStaleProbeDatabases(root);
  await root.raw(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  // The app identity needs its rights INSIDE the probe only (root builds the schema; every
  // later fixture/suite query runs as the application identity — never root).
  const hosts = (
    await root.raw('SELECT Host FROM mysql.user WHERE User = ?', [String(process.env.MYSQL_USER)])
  )[0] as Array<{ Host: string }>;
  for (const host of hosts) {
    await root.raw(
      `GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${String(process.env.MYSQL_USER).replaceAll("'", '')}'@'${host.Host}'`
    );
  }
  await root.raw('FLUSH PRIVILEGES');
  const db = createMysqlConnection({ ...config, database });
  try {
    await ensureMysqlStorageSchema(db);
  } catch (error) {
    await closeWorld(root, db, database);
    throw error;
  }
  const store = createMysqlStore(db);
  return {
    db,
    store,
    database,
    fresh: () => awaitingReset(resetWorld(), store),
    reset: resetWorld,
    close: async () => closeWorld(root, db, database),
  };

  async function resetWorld(): Promise<void> {
    // A straggler from the previous scenario may still hold a write lock for a moment
    for (let attempt = 0; ; attempt++) {
      try {
        await resetMysqlStorageTables(db);
        return;
      } catch (error) {
        if (attempt >= 20) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }
}

const closeWorld = async (root: Knex, db: Knex, database: string): Promise<void> => {
  try {
    await db.destroy();
  } catch {
    /* already closed */
  }
  try {
    await root.raw(`DROP DATABASE \`${database}\``);
  } catch {
    /* best effort */
  }
  try {
    await root.destroy();
  } catch {
    /* already closed */
  }
};
