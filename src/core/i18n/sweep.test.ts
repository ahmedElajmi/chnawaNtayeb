import { describe, expect, it } from 'vitest';
import {
  checkEntityTranslations,
  checkRecipeStepTranslations,
  extractEntityTranslations,
  extractRecipeStepTranslations,
} from './sweep';
import type { Recipe } from '../catalog/types';
import type { Ingredient } from '../catalog/types';
import type { UnitInfo } from '../units/info';
import type { Region } from '../accounts/types';

const recipe: Recipe = {
  id: 'REC_1',
  slug: 'osban',
  name_fr: 'Osban',
  name_derja: 'وسبان',
  name_ar: 'عصبان',
  description_fr: 'Plat du vendredi',
  description_derja: '',
  description_ar: 'طبق يوم الجمعة',
  image_url: '',
  prep_time_minutes: 30,
  chef_tip: { fr: 'Bien fermer', derja: '', ar: '', derja_ar: undefined },
  steps: [{ step_number: 1, instruction_fr: 'Couper', instruction_derja: 'اقطع', instruction_ar: 'اقطع' }],
} as unknown as Recipe;

const ingredient: Ingredient = {
  id: 'ING_1',
  name_fr: 'Tomate',
  name_derja: 'طماطم',
  name_ar: 'طماطم',
} as unknown as Ingredient;

const unit: UnitInfo = {
  id: 'UNT_1',
  label: 'Kilogramme',
  kind: 'mass',
  description_fr: 'Un kilo',
  description_derja: 'كيلو',
  description_ar: 'كيلوغرام',
} as unknown as UnitInfo;

const region: Region = { id: 'reg_tunis', name_fr: 'Tunis', name_ar: 'تونس' };

describe('extraction of the embedded localized fields (migration sweep)', () => {
  it('a recipe: one row per language holding a text; empty texts store NOTHING', () => {
    const rows = extractEntityTranslations('recipe', 'REC_1', recipe);
    expect(rows.map((r) => r.language)).toEqual(['fr', 'derja', 'ar']); // derja_ar absent
    expect(rows[0]).toEqual({
      id: 'TRA_REC_1-fr',
      entity_id: 'REC_1',
      language: 'fr',
      name: 'Osban',
      description: 'Plat du vendredi',
      tip: 'Bien fermer',
    });
    expect(rows[1]).toEqual({
      id: 'TRA_REC_1-derja',
      entity_id: 'REC_1',
      language: 'derja',
      name: 'وسبان', // description and tip empty: nothing stored
    });
    expect(rows[2]).toEqual({
      id: 'TRA_REC_1-ar',
      entity_id: 'REC_1',
      language: 'ar',
      name: 'عصبان',
      description: 'طبق يوم الجمعة',
    });
  });

  it('an ingredient: the optional derja_ar variant is taken when present', () => {
    const rows = extractEntityTranslations('ingredient', 'ING_1', ingredient);
    expect(rows.map((r) => r.language)).toEqual(['fr', 'derja', 'ar']);
    expect(rows[0]).toEqual({ id: 'TRA_ING_1-fr', entity_id: 'ING_1', language: 'fr', name: 'Tomate' });
    const withVariant = { ...ingredient, name_derja_ar: 'طماطم' };
    expect(extractEntityTranslations('ingredient', 'ING_1', withVariant).map((r) => r.language)).toEqual([
      'fr',
      'derja',
      'ar',
      'derja_ar',
    ]);
  });

  it('a unit: the label is the French name; the descriptions carry the variants', () => {
    const rows = extractEntityTranslations('unit', 'UNT_1', unit);
    expect(rows.map((r) => r.language)).toEqual(['fr', 'derja', 'ar']);
    expect(rows[0]).toEqual({
      id: 'TRA_UNT_1-fr',
      entity_id: 'UNT_1',
      language: 'fr',
      name: 'Kilogramme',
      description: 'Un kilo',
    });
    // No label invented for the other languages:
    expect(rows[1]).toEqual({
      id: 'TRA_UNT_1-derja',
      entity_id: 'UNT_1',
      language: 'derja',
      description: 'كيلو',
    });
    expect(rows[2]).toEqual({
      id: 'TRA_UNT_1-ar',
      entity_id: 'UNT_1',
      language: 'ar',
      description: 'كيلوغرام',
    });
  });

  it('a region: the two stored languages only (fr, ar)', () => {
    expect(extractEntityTranslations('region', 'reg_tunis', region)).toEqual([
      { id: 'TRA_reg_tunis-fr', entity_id: 'reg_tunis', language: 'fr', name: 'Tunis' },
      { id: 'TRA_reg_tunis-ar', entity_id: 'reg_tunis', language: 'ar', name: 'تونس' },
    ]);
  });

  it('is idempotent: extracting twice yields the same rows', () => {
    expect(extractEntityTranslations('recipe', 'REC_1', recipe)).toEqual(
      extractEntityTranslations('recipe', 'REC_1', recipe)
    );
  });
});

describe('lossless verification (exhaustive, before any old-field removal)', () => {
  it('passes when every non-empty text is stored unchanged (trimmed)', () => {
    expect(
      checkEntityTranslations('recipe', 'REC_1', recipe, extractEntityTranslations('recipe', 'REC_1', recipe))
    ).toEqual({
      ok: true,
      diffs: [],
    });
    expect(checkEntityTranslations('unit', 'UNT_1', unit, extractEntityTranslations('unit', 'UNT_1', unit))).toEqual({
      ok: true,
      diffs: [],
    });
    expect(
      checkEntityTranslations('region', 'reg_tunis', region, extractEntityTranslations('region', 'reg_tunis', region))
    ).toEqual({
      ok: true,
      diffs: [],
    });
  });

  it('flags a MISSING text (a non-empty text absent from the rows) — never silently accepted', () => {
    const rows = extractEntityTranslations('recipe', 'REC_1', recipe).filter((r) => r.language !== 'ar');
    const check = checkEntityTranslations('recipe', 'REC_1', recipe, rows);
    expect(check.ok).toBe(false);
    expect(check.diffs).toContainEqual({ where: 'REC_1/name/ar', reason: 'missing' });
    expect(check.diffs).toContainEqual({ where: 'REC_1/description/ar', reason: 'missing' });
    expect(check.diffs).not.toContainEqual({ where: 'REC_1/name/derja', reason: 'missing' }); // empty: nothing to lose
  });

  it('flags an ALTERED text and an INVENTED text', () => {
    const rows = extractEntityTranslations('recipe', 'REC_1', recipe).map((r) =>
      r.language === 'fr' ? { ...r, name: 'Osban!' } : r
    );
    expect(checkEntityTranslations('recipe', 'REC_1', recipe, rows).diffs).toContainEqual({
      where: 'REC_1/name/fr',
      reason: 'different',
    });
    const invented = [
      ...extractEntityTranslations('recipe', 'REC_1', recipe),
      // the derja description is empty in the item: a stored value would be an invention
      { id: 'TRA_REC_1-derja-bis', entity_id: 'REC_1', language: 'derja', description: 'inventé' } as never,
    ];
    expect(checkEntityTranslations('recipe', 'REC_1', recipe, invented).diffs).toContainEqual({
      where: 'REC_1/description/derja',
      reason: 'invented',
    });
  });

  it('never accepts two rows for the same language', () => {
    const rows = extractEntityTranslations('recipe', 'REC_1', recipe);
    expect(checkEntityTranslations('recipe', 'REC_1', recipe, [...rows, ...rows]).ok).toBe(false);
  });
});

describe('step sweep (stable ids — additive model evolution)', () => {
  const tagged = { ...recipe.steps[0], id: 'STP_58154512285117887245' };
  const untagged = { step_number: 2, instruction_fr: 'Cuire', instruction_derja: '', instruction_ar: '' };

  it('extracts only the steps WITH a stable id, counts the others (never guessed)', () => {
    const sweep = extractRecipeStepTranslations({ id: 'REC_1', steps: [tagged, untagged] });
    const expected: Record<string, unknown>[] = [
      {
        id: 'TRA_STP_58154512285117887245-fr',
        entity_id: 'STP_58154512285117887245',
        language: 'fr',
        instruction: recipe.steps[0].instruction_fr,
      },
      {
        id: 'TRA_STP_58154512285117887245-derja',
        entity_id: 'STP_58154512285117887245',
        language: 'derja',
        instruction: recipe.steps[0].instruction_derja,
      },
      {
        id: 'TRA_STP_58154512285117887245-ar',
        entity_id: 'STP_58154512285117887245',
        language: 'ar',
        instruction: recipe.steps[0].instruction_ar,
      },
    ];
    expect(sweep.rows).toEqual(expected.filter((r) => Object.keys(r).length > 3));
    expect(sweep.untaggedSteps).toBe(1);
  });

  it('verifies the step rows losslessly and reports the untagged steps', () => {
    const sweep = extractRecipeStepTranslations({ id: 'REC_1', steps: [tagged] });
    const check = checkRecipeStepTranslations({ id: 'REC_1', steps: [tagged, untagged] }, sweep.rows);
    expect(check.ok).toBe(true);
    expect(check.untaggedSteps).toBe(1);
    const altered = sweep.rows.map((r) => ({ ...r, instruction: 'autre' }));
    expect(checkRecipeStepTranslations({ id: 'REC_1', steps: [tagged] }, altered).diffs).toContainEqual({
      where: 'STP_58154512285117887245/instruction/fr',
      reason: 'different',
    });
  });
});
