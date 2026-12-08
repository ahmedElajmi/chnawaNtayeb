import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { UNIT_ALIASES_MARKER_ID, removeUnitAliases, verifyUnitAliasesRemoval } from './unitAliasesRemoval';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** GO M1: the DataStore backing is the REAL MySQL engine — one disposable scratch
 * database for the file; every scenario claims a fresh store (queued deterministic reset). */
let mysqlWorld: MysqlStorageWorld | null = null;
const m1 = (): MysqlStorageWorld => {
  if (!mysqlWorld) throw new Error('MySQL storage world missing — set MYSQL_* in .env');
  return mysqlWorld;
};

beforeAll(async () => {
  if (mysqlStorageConfigured) mysqlWorld = await createMysqlStorageWorld();
});

afterAll(async () => {
  await mysqlWorld?.close();
  mysqlWorld = null;
});

/** An alias row shaped like the archived backup (homogeneous `{alias, id, revision, unit_id}`). */
const aliasRow = (id: string, alias: string, unitId = id) => ({
  id,
  alias,
  revision: 1,
  unit_id: unitId,
});

describe.skipIf(!mysqlStorageConfigured)(
  'removeUnitAliases — removal of the legacy persisted alias structure (chef decision 27/11)',
  () => {
    it('removes every alias document, writes the completion marker LAST, and verifies the scope', async () => {
      const store = m1().fresh();
      await store.put('unit_aliases', 'alias-1', aliasRow('alias-1', 'c.à.s'));
      await store.put('unit_aliases', 'alias-2', aliasRow('alias-2', 'pièce', 'piece'));
      // A document of ANOTHER collection that must never be touched:
      await store.put('units', 'UNT_1', { id: 'UNT_1', code: 'PIECE', is_active: true });

      const report = await removeUnitAliases(store);
      expect(report.documentsRead).toBe(2);
      expect(report.documentsRemoved).toBe(2);
      expect(report.removed.map((r) => r.id)).toEqual(['alias-1', 'alias-2']);
      expect(report.collectionEmpty).toBe(true);
      expect(report.alreadyCompleted).toBe(false);
      // The marker stands, written after the removal:
      const marker = (await store.get('migration_unit_ids', UNIT_ALIASES_MARKER_ID)) as Record<string, unknown>;
      expect(marker.removed_count).toBe(2);
      const check = await verifyUnitAliasesRemoval(store);
      expect(check).toEqual({ ok: true, problems: [] });
      // STRICT SCOPE: no other collection touched (the unit survives verbatim):
      // (the stored shape adds the storage revision bookkeeping — content unchanged)
      const unit = (await store.get('units', 'UNT_1')) as Record<string, unknown>;
      expect(unit.id).toBe('UNT_1');
      expect(unit.code).toBe('PIECE');
      expect(unit.deleted).toBeUndefined();
    });

    it('is idempotent: the second run writes nothing', async () => {
      const store = m1().fresh();
      await store.put('unit_aliases', 'alias-1', aliasRow('alias-1', 'c.à.s'));
      await removeUnitAliases(store);
      const markerBefore = await store.get('migration_unit_ids', UNIT_ALIASES_MARKER_ID);
      const second = await removeUnitAliases(store);
      expect(second.alreadyCompleted).toBe(true);
      expect(second.documentsRemoved).toBe(0);
      expect(second.collectionEmpty).toBe(true);
      expect(await store.get('migration_unit_ids', UNIT_ALIASES_MARKER_ID)).toEqual(markerBefore);
    });

    it('is resumable: an interruption before the marker leaves a re-runnable state', async () => {
      const store = m1().fresh();
      await store.put('unit_aliases', 'alias-1', aliasRow('alias-1', 'c.à.s'));
      await store.put('unit_aliases', 'alias-2', aliasRow('alias-2', 'pièce', 'piece'));
      // Simulated interruption: documents already gone, no marker written yet.
      await store.remove('unit_aliases', 'alias-1');
      await store.remove('unit_aliases', 'alias-2');
      const report = await removeUnitAliases(store);
      expect(report.documentsRemoved).toBe(0); // nothing left to remove
      expect(report.alreadyCompleted).toBe(false);
      const check = await verifyUnitAliasesRemoval(store);
      expect(check.ok).toBe(true);
    });

    it('reports the anomaly when documents remain after the run (never silently reinterpreted)', async () => {
      const store = m1().fresh();
      await store.put('unit_aliases', 'alias-1', aliasRow('alias-1', 'c.à.s'));
      await removeUnitAliases(store);
      await store.put('unit_aliases', 'alias-3', aliasRow('alias-3', 'tête')); // re-created afterwards
      const check = await verifyUnitAliasesRemoval(store);
      expect(check.ok).toBe(false);
      expect(check.problems).toEqual(['1 live alias documents remain']);
    });

    it('the archived backup is RESTORABLE: every dumped row re-reads identically in an isolated store', async () => {
      // The real dump produced BEFORE any intervention (21 rows, read-only archive).
      const backup = JSON.parse(
        readFileSync('.vitest/audit-unit-aliases-2026-11-27/unit_aliases-before.json', 'utf8')
      ) as { rows: Record<string, unknown>[] };
      expect(backup.rows).toHaveLength(21);
      const store = m1().fresh();
      // Rollback path: put every row back verbatim (same ids, same fields), then re-read.
      for (const row of backup.rows) {
        const doc = row as Record<string, unknown>;
        await store.put('unit_aliases', String(doc.id), doc);
      }
      const ids = await store.ids('unit_aliases');
      expect(ids).toHaveLength(21);
      for (const row of backup.rows) {
        const doc = row as Record<string, unknown>;
        const restored = (await store.get('unit_aliases', String(doc.id))) as Record<string, unknown>;
        expect(restored.alias).toBe(doc.alias);
        expect(restored.unit_id).toBe(doc.unit_id);
        // The storage stamps its own revision (bookkeeping) — the CONTENT is verbatim:
        expect(
          Object.keys(restored)
            .filter((k) => k !== 'revision' && k !== 'updated_at')
            .sort()
        ).toEqual(
          Object.keys(doc)
            .filter((k) => k !== 'revision' && k !== 'updated_at')
            .sort()
        );
      }
    });
  }
);
