import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMysqlStorageWorld, mysqlStorageConfigured, type MysqlStorageWorld } from '../testing/mysqlStorage';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

import { sweepTranslations } from './translationSweep';
import { resolveTranslationDocTexts, translationDocId } from '../../src/core/i18n/persistence';
import type { Recipe } from '../../src/core/catalog/types';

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

const recipe = (): Record<string, unknown> => ({
  id: 'rec_osban',
  slug: 'osban',
  name_fr: 'Osban',
  name_derja: 'وسبان',
  name_ar: 'عصبان',
  description_fr: 'Plat du vendredi',
  description_derja: '',
  description_ar: '',
  chef_tip: { fr: 'Bien fermer', derja: '', ar: '' },
  steps: [{ step_number: 1, instruction_fr: 'Couper', instruction_derja: 'اقطع', instruction_ar: '' }],
  ingredients: [],
});

const ingredient = (): Record<string, unknown> => ({
  id: 'ing_tomate',
  name_fr: 'Tomate',
  name_derja: 'طماطم',
  name_ar: 'طماطم',
});

const unit = (): Record<string, unknown> => ({
  id: 'kg',
  label: 'Kilogramme',
  kind: 'mass',
  description_fr: 'Un kilo',
  description_derja: '',
  description_ar: '',
});

describe.skipIf(!mysqlStorageConfigured)('translationSweep (server migration, re-runnable)', () => {
  it('migrates every entity, tags the steps, proves the sweep lossless', async () => {
    const store = m1().fresh();
    await store.put('recipes', 'rec_osban', recipe());
    await store.put('ingredients', 'ing_tomate', ingredient());
    await store.put('units', 'kg', unit());
    await store.put('countries', 'TN', {
      id: 'TN',
      dial: '+216',
      enabled: true,
      regions: [{ id: 'reg_tunis', name_fr: 'Tunis', name_ar: 'تونس' }],
    });

    const report = await sweepTranslations(store);
    expect(report.untaggedSteps).toBe(0);
    expect(report.diffs).toEqual([]);
    expect(report.rowsWritten).toBeGreaterThan(0);

    // The recipe gained a STABLE step id, everything else untouched:
    const stored = (await store.get('recipes', 'rec_osban')) as unknown as Recipe;
    const stepId = stored.steps[0].id;
    expect(stepId).toMatch(/^STP_[0-9]{20}$/);
    expect(stored.name_fr).toBe('Osban');

    // The rows carry the texts and resolve through the shared fallback chain:
    const frRow = await store.get('recipe_translations', translationDocId('rec_osban', 'fr'));
    expect(frRow).toMatchObject({ name: 'Osban', description: 'Plat du vendredi', tip: 'Bien fermer' });
    const stepRow = await store.get('recipe_step_translations', translationDocId(stepId as string, 'fr'));
    expect(stepRow).toMatchObject({ instruction: 'Couper' });
    const unitRow = await store.get('unit_translations', translationDocId('kg', 'fr'));
    expect(unitRow).toMatchObject({ name: 'Kilogramme', description: 'Un kilo' });
    const regionRow = await store.get('region_translations', translationDocId('reg_tunis', 'ar'));
    expect(regionRow).toMatchObject({ name: 'تونس' });

    // The derja recipe row falls back at RESOLUTION time (no silent copy at migration):
    const derjaResolved = resolveTranslationDocTexts(
      'recipe',
      [
        frRow as never,
        (await store.get('recipe_translations', translationDocId('rec_osban', 'derja'))) as never,
        (await store.get('recipe_translations', translationDocId('rec_osban', 'ar'))) as never,
      ],
      'derja'
    );
    expect(derjaResolved.name).toBe('وسبان'); // the derja row exists (text was there)
    expect(derjaResolved.tip).toBe('Bien fermer'); // empty → falls back to fr, nothing copied
  });

  it('never overwrites a pre-existing diverging row: listed for review instead', async () => {
    const store = m1().fresh();
    await store.put('recipes', 'rec_osban', recipe());
    // A row someone wrote by hand, differing from the extraction:
    await store.put('recipe_translations', translationDocId('rec_osban', 'fr'), {
      id: translationDocId('rec_osban', 'fr'),
      entity_id: 'rec_osban',
      language: 'fr',
      name: 'Osban (corrigé à la main)',
    });

    const report = await sweepTranslations(store);
    expect(report.divergences).toContain(`recipe_translations/${translationDocId('rec_osban', 'fr')}`);
    // The manual correction is PRESERVED verbatim (never silently replaced):
    expect(await store.get('recipe_translations', translationDocId('rec_osban', 'fr'))).toMatchObject({
      name: 'Osban (corrigé à la main)',
    });
  });

  it('is idempotent: a second run writes nothing, skips everything, finds no diff', async () => {
    const store = m1().fresh();
    await store.put('recipes', 'rec_osban', recipe());
    await store.put('ingredients', 'ing_tomate', ingredient());
    await store.put('units', 'kg', unit());

    const first = await sweepTranslations(store);
    expect(first.rowsWritten).toBeGreaterThan(0);
    const firstStepId = ((await store.get('recipes', 'rec_osban')) as unknown as Recipe).steps[0].id;

    const second = await sweepTranslations(store);
    expect(second.rowsWritten).toBe(0);
    expect(second.rowsSkipped).toBe(first.rowsWritten);
    expect(second.stepIdsAssigned).toBe(0);
    expect(second.diffs).toEqual([]);
    // The step keeps its identity (never re-tagged):
    expect(((await store.get('recipes', 'rec_osban')) as unknown as Recipe).steps[0].id).toBe(firstStepId);
  });
});
