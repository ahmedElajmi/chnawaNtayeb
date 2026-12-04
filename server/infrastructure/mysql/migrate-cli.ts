/**
 * Migration CLI (npm run db:migrate): connects to the local MySQL configured by the
 * environment, applies the pending migrations of the socle, reports the result.
 * Read-only usage of the credentials (never printed); the connection is closed at exit.
 *
 * Étape A validation: this CLI is the "minimal migration" proof — it creates the
 * migration journal, is idempotent on re-run, and fails loudly on a configuration or
 * connectivity problem.
 */
import 'dotenv/config'; // the local credentials stay in .env — never printed here
import { createMysqlConnection, readMysqlConfig } from './connection';
import { MIGRATIONS, ensureAuthorizationTriggers, runMigrations } from './migrations';

async function main(): Promise<void> {
  const config = readMysqlConfig();
  const db = createMysqlConnection(config);
  try {
    const applied = await runMigrations(db, MIGRATIONS);
    if (applied.length === 0) {
      console.log(`MySQL ${config.host}:${config.port}/${config.database} — schema already up to date.`);
    } else {
      console.log(`MySQL ${config.host}:${config.port}/${config.database} — applied: ${applied.join(', ')}`);
    }
    // The SQL triggers of the Authorization defense in depth (A3-5) need the SUPER
    // privilege; every run retries their idempotent installation.
    await ensureAuthorizationTriggers(db);
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(`db:migrate failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
