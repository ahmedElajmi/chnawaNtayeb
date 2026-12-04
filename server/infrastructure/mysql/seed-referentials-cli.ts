/**
 * CLI of the referential seeder (`db:seed-referentials`, L3 stock finalization): fills
 * the definitive referential tables from the canonical core seeds, idempotently.
 * Run `npm run db:migrate` first — the seeder never DDLs. A second run inserts nothing
 * (criterion L3-D.4) and any source divergence (over-wide id, duplicate id) is refused
 * BEFORE any write. The report is printed; nothing is ever deleted.
 */

import { createMysqlConnection, readMysqlConfig } from './connection';
import { seedStockReferentials } from './seedReferentials';

async function main(): Promise<void> {
  const db = createMysqlConnection(readMysqlConfig());
  try {
    const report = await seedStockReferentials(db);
    console.log(
      `seed-referentials: ingredients ${report.ingredientsInserted} inserted (${report.ingredientsTotal} total), ` +
        `units ${report.unitsInserted} inserted (${report.unitsTotal} total).` +
        (report.foreignIngredients.length > 0
          ? ` Foreign ingredient rows present (informational, never deleted): ${report.foreignIngredients.join(', ')}.`
          : '') +
        (report.foreignUnits.length > 0
          ? ` Foreign unit rows present (informational, never deleted): ${report.foreignUnits.join(', ')}.`
          : '')
    );
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(`seed-referentials failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
