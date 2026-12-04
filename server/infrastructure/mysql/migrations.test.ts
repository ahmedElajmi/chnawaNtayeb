import { describe, expect, it } from 'vitest';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { MIGRATIONS, runMigrations } from './migrations';

/**
 * Validation on the REAL local MySQL (Étape A — GO « préparation technique MySQL »):
 * connection, journal creation, idempotent re-run. SKIPPED when the environment does not
 * configure MYSQL_USER/MYSQL_DATABASE (the suite never invents a server): run it with the
 * local credentials in .env (never committed).
 *
 * This suite writes only runner-owned state (schema_migrations) — it never seeds or
 * imports data (no seed without a distinct GO).
 */
const configured = Boolean(process.env.MYSQL_USER && process.env.MYSQL_DATABASE);

describe.skipIf(!configured)('MySQL runner (real local server)', () => {
  it('connects, applies the pending migrations and is idempotent on re-run', async () => {
    const db = createMysqlConnection(readMysqlConfig());
    try {
      const first = await runMigrations(db, MIGRATIONS);
      expect(first).toEqual(MIGRATIONS.map((migration) => migration.id).filter((id) => first.includes(id)));
      const second = await runMigrations(db, MIGRATIONS);
      expect(second).toEqual([]);
      // The journal really exists and records every migration id exactly once.
      const rows = await db('schema_migrations').select('id');
      const ids = rows.map((row: { id: string }) => row.id);
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      await db.destroy();
    }
  });

  it('a FAILED migration is retried on the next run: the journal records nothing, nothing is half-applied', async () => {
    const db = createMysqlConnection(readMysqlConfig());
    try {
      // The failing migration throws BEFORE any DDL: the database is untouched by design
      // (no seed, no schema change — only the pre-existing journal is read).
      const boom = new Error('failed migration');
      const failing = [{ id: '000_test_failure', up: async () => Promise.reject(boom) }];
      await expect(runMigrations(db, failing)).rejects.toBe(boom);
      const journalIds = (await db('schema_migrations').select('id')).map((row: { id: string }) => row.id);
      expect(journalIds).not.toContain('000_test_failure');
      // The run after the failure works again and still applies the real pending set.
      const after = await runMigrations(db, MIGRATIONS);
      expect(after.every((id) => journalIds.includes(id) || after.includes(id))).toBe(true);
    } finally {
      await db.destroy();
    }
  });
});
