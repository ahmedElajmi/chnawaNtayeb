/**
 * Bootstrap CLI of the first administrator (A-9, GO U2; super-admin opt-in GO U3):
 * `npm run db:bootstrap-admin`.
 *
 * Contract:
 * - the arguments come from the ENVIRONMENT (BOOTSTRAP_ADMIN_USERNAME / _EMAIL /
 *   _PASSWORD / _FIRST_NAME / _LAST_NAME / optional _LANGUAGE) — never printed, never
 *   stored outside the argon2id hash;
 * - the created account is ACTIVE and pre-verified (created out-of-band by the operator);
 *   by default it carries ZERO privilege;
 * - the U3 OPT-IN (BOOTSTRAP_ADMIN_SUPER=true) creates the SYSTEM ROLE (found by
 *   property) and attaches it to the fresh account, inside the SAME transaction:
 *   atomic, refused globally (`super-admin-exists`) when any active effective
 *   administrator already exists — the account is then NOT created;
 * - the super-admin path requires the DEDICATED bootstrap DB account
 *   (MYSQL_BOOTSTRAP_USER / MYSQL_BOOTSTRAP_PASSWORD): the CLI self-checks its identity
 *   (USER() username part = 'bootstrap_admin') and refuses otherwise — fail-closed (the
 *   SQL trigger enforces the same rule; both layers must agree);
 * - idempotent-resistant: an already-taken username is refused WITHOUT overwriting the
 *   existing account (repeated run never degrades anything); the transactional
 *   uniqueness protects concurrent runs (exactly one wins);
 * - the schema must be ready (005_authorization for the opt-in): the CLI refuses
 *   otherwise; the migration journal is untouched (db:migrate's business).
 */
import 'dotenv/config'; // the local credentials stay in .env — never printed here
import { createMysqlConnection, readMysqlConfig } from '../infrastructure/mysql/connection';
import {
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
  createMysqlSecuritySettingsRepository,
} from '../infrastructure/mysql/authenticationRepository';
import { FakeMailSender } from '../infrastructure/memory/authenticationStore';
import { bootstrapAdmin } from './service';

const BOOTSTRAP_DB_USER = 'bootstrap_admin'; // the single identity the SQL layer admits

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.length === 0) {
    console.error(`bootstrap-admin failed: ${name} is missing (see .env.example).`);
    process.exit(1);
  }
  return value;
}

async function main(): Promise<void> {
  const superAdmin = process.env.BOOTSTRAP_ADMIN_SUPER?.trim() === 'true';

  // The dedicated DB account is the ONLY identity the SQL layer admits for a system
  // role INSERT (migration 005 trigger): the CLI refuses to even connect otherwise.
  const config = readMysqlConfig({
    ...process.env,
    ...(process.env.MYSQL_BOOTSTRAP_USER ? { MYSQL_USER: process.env.MYSQL_BOOTSTRAP_USER } : {}),
    ...(process.env.MYSQL_BOOTSTRAP_PASSWORD !== undefined
      ? { MYSQL_PASSWORD: process.env.MYSQL_BOOTSTRAP_PASSWORD }
      : {}),
  });

  const db = createMysqlConnection(config);
  try {
    // The schema must be ready: refuse to create a half-backed administrator.
    const applied = new Set(
      (await db('schema_migrations').select('id')).map((row: { id: string }) => row.id as string)
    );
    if (!applied.has('004_authentication')) {
      console.error('bootstrap-admin failed: run `npm run db:migrate` first (004_authentication missing).');
      process.exitCode = 1;
      return;
    }
    if (superAdmin) {
      if (!applied.has('005_authorization')) {
        console.error('bootstrap-admin failed: run `npm run db:migrate` first (005_authorization missing).');
        process.exitCode = 1;
        return;
      }
      // Identity self-check (the CLI never relies on the trigger alone): the CONNECTING
      // user (USER()) must be the bootstrap identity — the username part, the
      // deployment rule mandating a single-host account.
      const who = await db.raw('SELECT SUBSTRING_INDEX(USER(), \'@\', 1) AS u');
      const connectedAs = String(who[0][0].u);
      if (connectedAs !== BOOTSTRAP_DB_USER) {
        console.error(
          `bootstrap-admin failed: the super-admin opt-in requires the dedicated bootstrap account ` +
            `(connected as '${connectedAs}', expected '${BOOTSTRAP_DB_USER}'). ` +
            'Set MYSQL_BOOTSTRAP_USER / MYSQL_BOOTSTRAP_PASSWORD — nothing was written.'
        );
        process.exitCode = 1;
        return;
      }
    }

    const deps = {
      authentication: createMysqlAuthenticationRepository(db),
      settings: createMysqlSecuritySettingsRepository(db),
      registration: createMysqlRegistration(db),
      mail: new FakeMailSender(true),
    };
    const user = await bootstrapAdmin(deps, {
      username: requiredEnv('BOOTSTRAP_ADMIN_USERNAME'),
      email: requiredEnv('BOOTSTRAP_ADMIN_EMAIL'),
      password: requiredEnv('BOOTSTRAP_ADMIN_PASSWORD'),
      firstName: requiredEnv('BOOTSTRAP_ADMIN_FIRST_NAME'),
      lastName: requiredEnv('BOOTSTRAP_ADMIN_LAST_NAME'),
      preferredLanguage: process.env.BOOTSTRAP_ADMIN_LANGUAGE ?? 'fr',
      ...(superAdmin ? { superAdmin: { systemRoleName: process.env.BOOTSTRAP_ADMIN_ROLE_NAME ?? 'super-admin' } } : {}),
    });
    console.log(
      superAdmin
        ? `bootstrap-admin: created ${user.userId} (${user.username}, active) and attached the SYSTEM ROLE — this account is the Super Admin.`
        : `bootstrap-admin: created ${user.userId} (${user.username}, active, zero privilege).`
    );
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error && error.message === 'username-taken') {
    console.error('bootstrap-admin failed: this username already exists (no overwrite — nothing changed).');
  } else if (error instanceof Error && error.message === 'email-taken') {
    console.error('bootstrap-admin failed: this e-mail already exists (no overwrite — nothing changed).');
  } else if (error instanceof Error && error.message === 'weak-password') {
    console.error('bootstrap-admin failed: the password does not meet the configured policy.');
  } else if (error instanceof Error && error.message === 'super-admin-exists') {
    console.error('bootstrap-admin failed: an active effective administrator already exists — refused globally (nothing was written).');
  } else {
    console.error(`bootstrap-admin failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exitCode = 1;
});
