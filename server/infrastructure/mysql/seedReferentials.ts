import type { Knex } from 'knex';
import { initialIngredients } from '@/core/catalog/seed/initialIngredients';
import { deriveUnitRegistrySeed } from '@/core/units/registrySeed';

/**
 * Idempotent referential seeder (L3 stock finalization): fills the DEFINITIVE minimal
 * referential tables (`ingredients`, `units` — one PK per row, arbitrage option A § 12
 * ter) from the CANONICAL CORE seeds. The core is the single source of truth of the ids;
 * nothing is ever imported from Firestore and no business column is written (the tables
 * stay PK-only by design — the domain rebuilds enrich their own tables with ADD COLUMN).
 *
 * Idempotence (criterion L3-D.4): a second run inserts NOTHING — the missing ids are
 * recomputed every time, and the report says so.
 *
 * Divergence detection (never INSERT IGNORE): a seed id longer than the definitive
 * column would silently truncate or error at write time — it is a SOURCE divergence and
 * is refused BEFORE any write; a duplicate id inside a seed is refused too. Rows already
 * present are left untouched (they ARE the referential) and rows present in the table
 * but absent from the seeds are REPORTED (informational — the seeder never deletes, the
 * migration runner owns the schema and the seeder never DDLs).
 */

/** The definitive column widths of the migration 001 (T-2). */
const WIDTH = { ingredient: 64, unit: 24 } as const;

export interface SeedReport {
  ingredientsTotal: number;
  ingredientsInserted: number;
  unitsTotal: number;
  unitsInserted: number;
  /** Rows present in the table but NOT in the seeds (informational, never deleted). */
  foreignIngredients: string[];
  foreignUnits: string[];
}

export async function seedStockReferentials(db: Knex): Promise<SeedReport> {
  for (const table of ['ingredients', 'units'] as const) {
    if (!(await db.schema.hasTable(table))) {
      throw new Error(`seed-referentials: table '${table}' is missing — run \`npm run db:migrate\` first (the seed never DDLs)`);
    }
  }

  const ingredientIds = initialIngredients.map((ingredient) => ingredient.id);
  const unitIds = deriveUnitRegistrySeed().units.map((unit) => unit.record.id);

  const tooLongIngredients = ingredientIds.filter((id) => id.length > WIDTH.ingredient);
  const tooLongUnits = unitIds.filter((id) => id.length > WIDTH.unit);
  if (tooLongIngredients.length > 0 || tooLongUnits.length > 0) {
    throw new Error(
      'seed-referentials: seed ids exceed the definitive column widths (source divergence, refused before any write) —' +
        ` ingredients>64: ${tooLongIngredients.join(', ')}; units>24: ${tooLongUnits.join(', ')}`
    );
  }
  for (const [kind, ids] of [
    ['ingredients', ingredientIds],
    ['units', unitIds],
  ] as const) {
    if (new Set(ids).size !== ids.length) {
      throw new Error(`seed-referentials: duplicate ids inside the core seed '${kind}' (source divergence, refused)`);
    }
  }

  const presentIngredients = new Set(
    ((await db('ingredients').select('ingredient_id')) as Array<{ ingredient_id: string }>).map((r) => r.ingredient_id)
  );
  const presentUnits = new Set(
    ((await db('units').select('unit_id')) as Array<{ unit_id: string }>).map((r) => r.unit_id)
  );

  const missingIngredients = ingredientIds.filter((id) => !presentIngredients.has(id));
  const missingUnits = unitIds.filter((id) => !presentUnits.has(id));

  if (missingIngredients.length > 0) {
    await db.batchInsert(
      'ingredients',
      missingIngredients.map((id) => ({ ingredient_id: id })),
      200
    );
  }
  if (missingUnits.length > 0) {
    await db.batchInsert(
      'units',
      missingUnits.map((id) => ({ unit_id: id })),
      200
    );
  }

  return {
    ingredientsTotal: ingredientIds.length,
    ingredientsInserted: missingIngredients.length,
    unitsTotal: unitIds.length,
    unitsInserted: missingUnits.length,
    foreignIngredients: [...presentIngredients].filter((id) => !ingredientIds.includes(id)).sort(),
    foreignUnits: [...presentUnits].filter((id) => !unitIds.includes(id)).sort(),
  };
}
