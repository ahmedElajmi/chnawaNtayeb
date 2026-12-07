/**
 * The LAST-ADMIN guard of U3 executed on a REAL MySQL world with NO active holder:
 * the two scenarios that assume the "zero-holder" base are structurally unbuildable on
 * the development database (the REAL Super Admin lives there and is NEVER touched —
 * they were ctx.skip()-ed there). This suite builds its OWN scratch database
 * (`recipe_project_lastadmin_probe`), runs the schema migrations INSIDE it, seeds only
 * fixture administrators (`u-auth-test-probe-*`) and exercises the guard on the real
 * storage: the denied revocation rolls back, the stranded role disable is refused.
 *
 * The scratch database is OWNER exclusively by this suite: it is dropped at afterAll;
 * a pre-existing one is dropped ONLY after checking it holds no user outside the
 * fixture namespace (a loud failure otherwise — never a silent reset).
 *
 * Run against the REAL MySQL when MYSQL_USER/MYSQL_DATABASE/MYSQL_ROOT_PASSWORD are
 * configured (the documented operator environment: `.env` loaded, container dev-mysql
 * up). The same guard logic also stays covered by the memory reference in the shared
 * conformity suite (always run).
 */
import { afterAll, describe, expect, it } from 'vitest';
import knex, { type Knex } from 'knex';
import { ADMIN_PERMISSION } from '@/core/authorization';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { MIGRATIONS, runMigrations } from './migrations';
import { createMysqlUserRepository } from './userRepository';
import { createMysqlAuthorizationPort } from './authorizationRepository';
import { countActiveAdmins, disableRole, revokePermission } from '../../authorization/service';

const configured = !!process.env.MYSQL_USER && !!process.env.MYSQL_DATABASE && !!process.env.MYSQL_ROOT_PASSWORD;
const PROBE = 'recipe_project_lastadmin_probe';

/** A probe-scoped connection (root for the schema control, or the app identity INSIDE
 *  the probe): the same security opt-ins as the production factory (public-key opt-in,
 *  UTC datetimes). The opt-in follows the env contract, never an implicit always-on. */
const probeConnection = (
  identity: 'root' | 'app',
  database: string
): {
  client: 'mysql2';
  connection: Record<string, unknown>;
} => ({
  client: 'mysql2' as const,
  connection: {
    host: (process.env.MYSQL_HOST ?? '127.0.0.1').trim(),
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: identity === 'root' ? 'root' : process.env.MYSQL_USER,
    password: identity === 'root' ? process.env.MYSQL_ROOT_PASSWORD : process.env.MYSQL_PASSWORD,
    database,
    charset: 'utf8mb4',
    timezone: 'Z',
    ...(process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL?.trim() === 'true' ? { allowPublicKeyRetrieval: true } : {}),
  },
});

let root: Knex | null = null; // schema control only (CREATE/DROP) — no fixture traffic
let db: Knex | null = null; // the app-shaped connection INSIDE the probe database
let adminId = '';
let adminRoleId = '';

const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'none';
  } catch (error) {
    return (error as { code?: string }).code ?? 'unexpected';
  }
};

describe.skipIf(!configured)('the last-admin guard (a holder-free REAL MySQL world — scratch database)', () => {
  it('setup: provisions the scratch database (guard-protected), its schema and the fixtures', async () => {
    root = knex(probeConnection('root', ''));
    const exists = (
      await root.raw('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [PROBE])
    )[0].length as number;
    if (exists > 0) {
      // SAFETY GUARD: the probe is suite-owned. Anything holding a non-fixture user is
      // NOT ours — failing loud here (not dropping it) is the only honest behaviour.
      const audit = knex(probeConnection('app', PROBE));
      try {
        const rows = (await audit.raw("SELECT COUNT(*) AS n FROM users WHERE username NOT LIKE 'u-auth-%'"))[0][0] as {
          n: number;
        };
        if (Number(rows.n) > 0)
          throw new Error(
            `the probe database ${PROBE} holds ${rows.n} non-fixture user(s): refusing to touch a foreign database`
          );
      } finally {
        await audit.destroy();
      }
      await root.raw(`DROP DATABASE \`${PROBE}\``);
    }
    await root.raw(`CREATE DATABASE \`${PROBE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    // The app identity needs its rights INSIDE the probe only (root builds the schema;
    // every later fixture/suite query runs as the application identity — never root).
    const hosts = (
      await root.raw('SELECT Host FROM mysql.user WHERE User = ?', [String(process.env.MYSQL_USER)])
    )[0] as Array<{ Host: string }>;
    for (const host of hosts) {
      await root.raw(
        `GRANT ALL PRIVILEGES ON \`${PROBE}\`.* TO '${String(process.env.MYSQL_USER).replaceAll("'", '')}'@'${host.Host}'`
      );
    }
    await root.raw('FLUSH PRIVILEGES');
    // The migrations (triggers included) install under the ROOT identity: the SQL-layer
    // defense needs SUPER (the same way the operator applies them to the real schema).
    const rootProbe = knex(probeConnection('root', PROBE));
    try {
      await runMigrations(rootProbe, MIGRATIONS);
    } finally {
      await rootProbe.destroy();
    }
    db = createMysqlConnection(readMysqlConfig({ ...process.env, MYSQL_DATABASE: PROBE }));

    const repo = createMysqlUserRepository(db);
    const port = createMysqlAuthorizationPort(db);
    const admin = await repo.create({
      username: `u-auth-tpa${Date.now()}`.slice(0, 32),
      email: `u-auth-tpa${Date.now()}@example.test`,
      firstName: 'Probe',
      lastName: 'Admin',
      preferredLanguage: 'fr',
      status: 'active',
    });
    adminId = admin.userId;
    const role = await port.createRole('conformity-probe-admin', [ADMIN_PERMISSION], Date.now());
    await port.grantUserRole(adminId, role.roleId, Date.now());
    adminRoleId = role.roleId;
    // The probe world is really holder-free BEFORE the scenarios (fixtures only).
    const probeRows = (
      await db.raw('SELECT 1 AS one FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [PROBE])
    )[0] as unknown[];
    expect(probeRows.length).toBe(1);
    expect(await countActiveAdmins({ users: repo, port, critical: port.critical })).toBe(1);
    expect(await port.can(adminId, ADMIN_PERMISSION)).toBe(true);
  }, 30_000);

  it('rolls back a revocation that would leave ZERO active effective administrator', async () => {
    const repo = createMysqlUserRepository(db!);
    const port = createMysqlAuthorizationPort(db!);
    expect(adminId).toBeTruthy();
    expect(
      await codeOf(() =>
        revokePermission({ users: repo, port, critical: port.critical }, adminId, adminRoleId, ADMIN_PERMISSION)
      )
    ).toBe('last-admin');
    // The permission SURVIVES (the denied revocation rolls back — nothing partial).
    expect(await port.can(adminId, ADMIN_PERMISSION)).toBe(true);
    expect(await countActiveAdmins({ users: repo, port, critical: port.critical })).toBe(1);
  });

  it('refuses a role disable that would strand the last administrator', async () => {
    const repo = createMysqlUserRepository(db!);
    const port = createMysqlAuthorizationPort(db!);
    expect(await codeOf(() => disableRole({ users: repo, port, critical: port.critical }, adminId, adminRoleId))).toBe(
      'last-admin'
    );
    expect(await port.can(adminId, ADMIN_PERMISSION)).toBe(true);
    const rows = await db!('roles').where('role_id', adminRoleId).select('status'); // nothing partial
    expect(rows[0]?.status).toBe('active');
  });

  afterAll(async () => {
    try {
      if (db) await db.destroy();
      if (root) {
        // The grant rows live in mysql.db beyond the schema itself: revoke BEFORE the
        // drop so the server's own bookkeeping never keeps a dangling privilege entry.
        let hosts: Array<{ Host: string }> = [];
        try {
          hosts = (
            await root.raw('SELECT Host FROM mysql.user WHERE User = ?', [String(process.env.MYSQL_USER)])
          )[0] as Array<{ Host: string }>;
        } catch {
          hosts = [];
        }
        for (const host of hosts) {
          try {
            await root.raw(
              `REVOKE ALL PRIVILEGES ON \`${PROBE}\`.* FROM '${String(process.env.MYSQL_USER).replaceAll("'", '')}'@'${host.Host}'`
            );
          } catch {
            // already absent (a previous teardown) — nothing to revoke
          }
        }
        await root.raw(`DROP DATABASE IF EXISTS \`${PROBE}\``);
      }
    } catch {
      // the drop is best-effort in teardown; the next run re-provisions (guard above)
    } finally {
      if (root) await root.destroy();
    }
  });
});
