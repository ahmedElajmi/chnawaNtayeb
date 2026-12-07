/**
 * The Authorization contract executed against the REAL local MySQL (gated: skipped
 * without the MYSQL_* environment, like every socle suite). The shared conformity
 * specification runs against the MySQL adapter; the MySQL-specific guarantees follow
 * (anchor fail-closed, bootstrap concurrency, SQL defense in depth).
 *
 * Fixtures only (usernames `u-auth-test-*`, roles/groups `conformity-*`), cleaned in
 * afterAll — no seed, no business data. The system-role fixture rows are removed with
 * them (the privileged bootstrap rows of the REAL chef account are never touched —
 * there are none in this database).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { ADMIN_PERMISSION, ALL_PERMISSIONS } from '@/core/authorization';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { MIGRATIONS, runMigrations } from './migrations';
import { createMysqlUserRepository } from './userRepository';
import {
  createMysqlAuthorizationPort,
  createMysqlSystemRoleStore,
  acquireAuthorizationGuard,
} from './authorizationRepository';
import { AuthorizationError } from '../../authorization/ports';
import { authorizationConformity } from '../../authorization/conformity';
import { bootstrapAdmin } from '../../authentication/service';
import {
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
  createMysqlSecuritySettingsRepository,
} from './authenticationRepository';
import { FakeMailSender } from '../memory/authenticationStore';

const configured = !!process.env.MYSQL_USER && !!process.env.MYSQL_DATABASE;
/**
 * Second-tier gating (GO corrections U3): the tests that legitimately CREATE a system
 * role need the DEDICATED bootstrap identity (the A3-5 trigger refuses every other).
 * Without MYSQL_BOOTSTRAP_USER/_PASSWORD these tests SKIP with a DOCUMENTED reason —
 * never silently: the skip is visible in the report and the refusal logic stays covered
 * by the memory reference, the service checks and the trigger behavior tests.
 */
const bootstrapConfigured = !!process.env.MYSQL_BOOTSTRAP_USER && !!process.env.MYSQL_BOOTSTRAP_PASSWORD;
const warnBootstrapSkip = (what: string): void => {
  console.warn(
    `[mysql suite] SKIP (documented): ${what} needs the bootstrap identity (MYSQL_BOOTSTRAP_USER/_PASSWORD) — ` +
      'the A3-5 trigger forbids creating the system-role line under any other identity. ' +
      'These tests run as soon as the operator provisions the account (never a silent skip).'
  );
};
/** The LEGITIMATE bootstrap identity: its own connection, built from the dedicated
 *  account (never the runtime account) — the same mechanism the real bootstrap uses. */
let bootstrapDb: Knex | null = null;
const bh = (): Knex =>
  (bootstrapDb ??= createMysqlConnection(
    readMysqlConfig({
      ...process.env,
      MYSQL_USER: process.env.MYSQL_BOOTSTRAP_USER,
      MYSQL_PASSWORD: process.env.MYSQL_BOOTSTRAP_PASSWORD,
    })
  ));
const closeBootstrap = async (): Promise<void> => {
  if (bootstrapDb) await bootstrapDb.destroy();
  bootstrapDb = null;
};

let db: Knex | null = null;
const dbh = (): Knex => (db ??= createMysqlConnection(readMysqlConfig()));

const cleanup = async (): Promise<void> => {
  if (!db) return;
  await db.transaction(async (trx) => {
    // Fixture keys: the users `u-auth-%`, the roles/groups `conformity-%`. The deletion
    // order follows the FKs (assignment tables first, then parents). A fixture-created
    // SYSTEM role line is removed ONLY when nothing attaches it — a real bootstrap line
    // (the chef's account) always carries an attachment and is never touched.
    const fixtureUsers = await trx('users').where('username', 'like', 'u-auth-%').select('user_id');
    const userIds = fixtureUsers.map((row: { user_id: string }) => row.user_id);
    const fixtureRoles = await trx('roles').where('name', 'like', 'conformity-%').select('role_id');
    const roleIds = fixtureRoles.map((row: { role_id: string }) => row.role_id);
    const fixtureGroups = await trx('groups').where('name', 'like', 'conformity-%').select('group_id');
    const groupIds = fixtureGroups.map((row: { group_id: string }) => row.group_id);
    if (userIds.length > 0) {
      await trx('user_roles').whereIn('user_id', userIds).del();
      await trx('user_groups').whereIn('user_id', userIds).del();
    }
    if (roleIds.length > 0) {
      await trx('user_roles').whereIn('role_id', roleIds).del();
      await trx('role_permissions').whereIn('role_id', roleIds).del();
      await trx('group_roles').whereIn('role_id', roleIds).del();
    }
    if (groupIds.length > 0) {
      await trx('group_roles').whereIn('group_id', groupIds).del();
      await trx('user_groups').whereIn('group_id', groupIds).del();
    }
    if (roleIds.length > 0) await trx('roles').whereIn('role_id', roleIds).del();
    if (groupIds.length > 0) {
      await trx('groups').whereIn('group_id', groupIds).del();
    }
    if (userIds.length > 0) {
      await trx('authentication').whereIn('user_id', userIds).del();
      await trx('users').whereIn('user_id', userIds).del();
    }
    // The system-role line ('super-admin', seeded through the LEGITIMATE bootstrap
    // identity) is IMMUTABLE BY DESIGN: the A3-5 trigger refuses its DELETE for every
    // identity — attempting it would abort this whole cleanup transaction (rollback of
    // every fixture). Since the REAL bootstrap, the line legitimately carries the
    // holder of the actual Super Admin account: that attachment is NEVER removed,
    // modified or detached. The cleanup invariant is therefore: NO residual attachment
    // pointing at a FIXTURE user (u-auth-%) — a legitimate holder outside the fixtures
    // is expected and respected.
    const system = await trx('roles').where('is_system', 1).where('name', 'super-admin').select('role_id');
    for (const row of system) {
      const fixtureHolders = await trx('user_roles')
        .join('users', 'users.user_id', 'user_roles.user_id')
        .where('user_roles.role_id', row.role_id)
        .where('users.username', 'like', 'u-auth-%');
      if (fixtureHolders.length > 0) {
        throw new Error(
          `cleanup invariant violated: the system role ${row.role_id} still carries ${fixtureHolders.length} fixture attachment(s)`
        );
      }
    }
  });
};

/** True when an ACTIVE effective administrator exists OUTSIDE the fixtures (the real
 *  Super Admin, since the actual bootstrap): the A3-13 bootstrap concurrency observes a
 *  CLOSED creation channel in that world (both runs refused GLOBALLY). */
let realHolderPresent = false;

beforeAll(async () => {
  if (!configured) return;
  dbh();
  await runMigrations(dbh(), MIGRATIONS);
  await cleanup();
  const rows = await dbh().raw(
    'SELECT COUNT(DISTINCT u.user_id) AS n ' +
      'FROM users u ' +
      "WHERE u.status = 'active' AND u.username NOT LIKE 'u-auth-%' " +
      'AND ( ' +
      'EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.role_id = ur.role_id ' +
      "WHERE ur.user_id = u.user_id AND r.status = 'active' AND r.is_system = 1) " +
      'OR EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id ' +
      'JOIN roles r ON r.role_id = ur.role_id ' +
      "WHERE ur.user_id = u.user_id AND r.status = 'active' AND rp.permission_id = 'authorization.manage') " +
      ')'
  );
  realHolderPresent = Number(rows[0][0].n) > 0;
});

afterAll(async () => {
  await closeBootstrap(); // the bootstrap-identity connection (when opened)
  if (!configured || !db) return;
  await cleanup();
  await db.destroy();
});

describe.skipIf(!configured)('Authorization conformity — real local MySQL', () => {
  // holderFreeScenarios: 'excluded' — the REAL Super Admin lives in this database and is
  // never touched: the two zero-holder scenarios are structurally unbuildable here. They
  // run AGAINST A REAL MySQL WORLD in the dedicated scratch-database suite
  // (lastAdminGuard.test.ts) and against the memory reference. Registered nowhere here:
  // no runtime skip is ever reported.
  authorizationConformity(
    () => {
      const repo = createMysqlUserRepository(dbh());
      const port = createMysqlAuthorizationPort(dbh());
      let counter = 0;
      return {
        deps: { users: repo, port, critical: port.critical },
        user: async (index: number) =>
          repo.create({
            username: `u-auth-test-${index}-${counter++}`,
            email: `u-auth-test-${index}-${counter}@example.test`,
            firstName: `Fix${index}`,
            lastName: 'Ture',
            preferredLanguage: 'fr',
            status: 'active',
          }),
        seedRole: async (userId: string, permissions: string[], name: string) => {
          const role = await port.createRole(name, permissions, Date.now());
          await port.grantUserRole(userId, role.roleId, Date.now());
          return role.roleId;
        },
        systemRoleAvailable: bootstrapConfigured,
        seedSystemRole: async (): Promise<'seeded' | 'unavailable'> => {
          // The system-role line can ONLY be created through the bootstrap identity (the
          // A3-5 trigger refuses everything else) — the legitimate mechanism, no bypass.
          if (!bootstrapConfigured) return 'unavailable';
          const roles = createMysqlSystemRoleStore(bh());
          const existing = await roles.findSystemRole();
          if (existing) return 'seeded';
          await roles.createSystemRole('super-admin', Date.now());
          return 'seeded';
        },
        cleanup,
      };
    },
    { holderFreeScenarios: 'excluded' } // the zero-holder scenarios live in lastAdminGuard.test.ts
  );

  it('confers the WHOLE registry dynamically (system role, privileged seed)', async (ctx) => {
    if (!bootstrapConfigured) {
      warnBootstrapSkip('the dynamic system-role conferral on real MySQL');
      ctx.skip();
      return;
    }
    const repo = createMysqlUserRepository(dbh());
    const port = createMysqlAuthorizationPort(dbh());
    const sysUser = await repo.create({
      username: `u-auth-test-sys-${Date.now()}`,
      email: `u-auth-test-sys-${Date.now()}@example.test`,
      firstName: 'Sys',
      lastName: 'Teme',
      preferredLanguage: 'fr',
      status: 'active',
    });
    const roles = createMysqlSystemRoleStore(bh()); // the bootstrap identity creates it
    const role = (await roles.findSystemRole()) ?? (await roles.createSystemRole('super-admin', Date.now()));
    await roles.attachSystemRoleToUser(sysUser.userId, role.roleId, Date.now());
    expect(await port.effectivePermissionsFor(sysUser.userId)).toEqual([...ALL_PERMISSIONS]);
    expect(await port.can(sysUser.userId, ADMIN_PERMISSION)).toBe(true);
  });
});

describe.skipIf(!configured)('Authorization — MySQL-specific guarantees', () => {
  it('fails CLOSED when the anchor row is absent (rollback, storage-unavailable)', async () => {
    await db!
      .transaction(async (trx) => {
        await trx('authorization_guard').del(); // simulate the absence (rolled back below)
        let observed: unknown = null;
        try {
          await acquireAuthorizationGuard(trx);
        } catch (error) {
          observed = error;
        }
        expect(observed).toBeInstanceOf(AuthorizationError);
        expect((observed as AuthorizationError).code).toBe('storage-unavailable');
        throw new Error('rollback-driver'); // undo the deletion — nothing is committed
      })
      .catch((error) => {
        if (!(error instanceof Error) || error.message !== 'rollback-driver') throw error;
      });
    // the guard row SURVIVES (the rollback undid the deletion)
    const rows = await dbh()('authorization_guard').where('guard_id', 1);
    expect(rows).toHaveLength(1);
  });

  it('the bootstrap concurrency: TWO parallel super-admin runs, exactly ONE success (A3-13)', async (ctx) => {
    if (!bootstrapConfigured) {
      warnBootstrapSkip('the A3-13 bootstrap concurrency on real MySQL');
      ctx.skip();
      return;
    }
    const stamp = Date.now();
    const input = (suffix: number) => ({
      username: `u-auth-boot-${stamp}-${suffix}`,
      email: `u-auth-boot-${stamp}-${suffix}@example.test`,
      password: 'Boot-Admin-Passw0rd!',
      firstName: 'Boot',
      lastName: 'Strap',
      preferredLanguage: 'fr',
      superAdmin: { systemRoleName: 'conformity-super-role' },
    });
    const deps = {
      authentication: createMysqlAuthenticationRepository(dbh()),
      settings: createMysqlSecuritySettingsRepository(dbh()),
      registration: createMysqlRegistration(dbh()),
      mail: new FakeMailSender(true),
      now: () => Date.now(),
    };
    const results = await Promise.allSettled([bootstrapAdmin(deps, input(1)), bootstrapAdmin(deps, input(2))]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    // exactly one global refusal, `super-admin-exists` (both branches use it)
    expect(
      refused.every(
        (r) =>
          (r as PromiseRejectedResult).reason instanceof AuthorizationError &&
          (r as PromiseRejectedResult).reason.code === 'super-admin-exists'
      )
    ).toBe(true);
    if (realHolderPresent) {
      // POST-bootstrap world: a real active Super Admin exists — A3-13 refuses BOTH
      // runs globally (the creation channel is CLOSED by the guard itself); nothing
      // is created, nothing grows. The one-winner serialization was proven
      // pre-bootstrap on real MySQL and is covered by the memory suite.
      expect(fulfilled).toHaveLength(0);
      // the refused runs created NO account (each composition rolls back as a whole)
      const bootUsersPost = await dbh()('users').where('username', 'like', `u-auth-boot-${stamp}-%`);
      expect(bootUsersPost).toHaveLength(0);
    } else {
      // PRE-bootstrap world: exactly ONE claimant wins the whole composition.
      expect(fulfilled).toHaveLength(1);
      // the winner IS an active effective administrator (attached to a system role —
      // found by property: the fixture's own 'super-admin' line may win the find-or-create)
      const bootUsers = await dbh()('users').where('username', 'like', `u-auth-boot-${stamp}-%`);
      expect(bootUsers).toHaveLength(1);
      const holders = await createMysqlAuthorizationPort(dbh()).effectivePermissionsFor(
        (bootUsers[0] as { user_id: string }).user_id
      );
      expect(holders).toEqual([...ALL_PERMISSIONS]);
    }
    // no NEW system role line appeared (the anchor serialized the two runs)
    const sysCount = Number(
      ((await dbh().raw('SELECT COUNT(*) AS n FROM roles WHERE is_system = 1'))[0][0] as { n: number }).n
    );
    expect(sysCount).toBe(1);
  });

  it('the super-admin refusal is GLOBAL: no account, nothing partial', async (ctx) => {
    if (!bootstrapConfigured) {
      warnBootstrapSkip('the global super-admin-exists refusal on real MySQL');
      ctx.skip();
      return;
    }
    const stamp = Date.now();
    const deps = {
      authentication: createMysqlAuthenticationRepository(dbh()),
      settings: createMysqlSecuritySettingsRepository(dbh()),
      registration: createMysqlRegistration(dbh()),
      mail: new FakeMailSender(true),
      now: () => Date.now(),
    };
    let refused: unknown = null;
    try {
      await bootstrapAdmin(deps, {
        username: `u-auth-boot2-${stamp}`,
        email: `u-auth-boot2-${stamp}@example.test`,
        password: 'Boot-Admin-Passw0rd!',
        firstName: 'Boot',
        lastName: 'Strap',
        preferredLanguage: 'fr',
        superAdmin: { systemRoleName: 'conformity-super-role' },
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(AuthorizationError);
    expect((refused as AuthorizationError).code).toBe('super-admin-exists');
    const rows = await dbh()('users').where('username', `u-auth-boot2-${stamp}`);
    expect(rows).toHaveLength(0); // the account does NOT exist
    // and still exactly ONE system role line in total (no growth, nothing partial)
    const sysCount = Number(
      ((await dbh().raw('SELECT COUNT(*) AS n FROM roles WHERE is_system = 1'))[0][0] as { n: number }).n
    );
    expect(sysCount).toBe(1);
  });

  it('the SQL defense in depth (A3-5): always-on proofs WITHOUT a system line (transaction + rollback)', async () => {
    const triggers = await dbh().raw(
      'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()'
    );
    const installed = triggers[0].length;
    if (installed === 0) {
      console.warn(
        '[mysql suite] triggers NOT installed (needs SUPER or log_bin_trust_function_creators=1): ' +
          'the SQL-layer tests are skipped — a DEPLOYMENT GAP, loudly reported (the backend layers enforce the rules).'
      );
      return;
    }
    expect(installed).toBe(3);
    // EVERYTHING below happens in ONE transaction and ends with an EXPLICIT rollback:
    // no data change survives, no trigger is bypassed or disabled.
    const attempts: Array<{ test: string; result: string; errno?: number }> = [];
    try {
      await dbh().transaction(
        async (trx) => {
          await trx.raw(
            "INSERT INTO roles (role_id, name, is_system, status, created_at, updated_at) VALUES ('ROL_99999999999999999901', 'conformity-trigger-probe', 0, 'active', NOW(3), NOW(3))"
          );
          const attempt = async (label: string, sql: string): Promise<void> => {
            try {
              const r = await trx.raw(sql);
              attempts.push({
                test: label,
                result: `ACCEPTED (affected: ${(r[0] as { affectedRows?: number }).affectedRows ?? 0})`,
              });
            } catch (error) {
              const err = error as { errno?: number };
              attempts.push({ test: label, result: `REFUSED (errno ${err.errno})`, errno: err.errno });
            }
          };
          // anti-promotion ASCENDING: an ordinary role can NEVER become the system one
          await attempt(
            'UPDATE is_system 0->1',
            "UPDATE roles SET is_system = 1 WHERE role_id = 'ROL_99999999999999999901'"
          );
          // ordinary roles keep working (no side effect on non-system rows)
          await attempt(
            'UPDATE name (must pass)',
            "UPDATE roles SET name = 'conformity-trigger-probe-2' WHERE role_id = 'ROL_99999999999999999901'"
          );
          // the INSERT reservation for the bootstrap identity (runtime account)
          await attempt(
            'INSERT is_system=1 by the runtime identity',
            "INSERT INTO roles (role_id, name, is_system, status, created_at, updated_at) VALUES ('ROL_99999999999999999902', 'conformity-forged-system', 1, 'active', NOW(3), NOW(3))"
          );
          // explicit rollback driver — nothing below commits
          throw new Error('__FORCE_ROLLBACK__');
        },
        { isolationLevel: 'read committed' }
      );
      throw new Error('the rollback driver must have thrown');
    } catch (error) {
      expect((error as Error).message).toBe('__FORCE_ROLLBACK__');
    }
    expect(attempts.find((a) => a.test === 'UPDATE is_system 0->1')?.errno).toBe(1644);
    expect(attempts.find((a) => a.test === 'UPDATE name (must pass)')?.result).toContain('ACCEPTED');
    expect(attempts.find((a) => a.test === 'INSERT is_system=1 by the runtime identity')?.errno).toBe(1644);
    // nothing survived
    const residue = await dbh().raw("SELECT COUNT(*) AS n FROM roles WHERE role_id LIKE 'ROL_99999999999999%'");
    expect(Number(residue[0][0].n)).toBe(0);
  });

  it('the SQL defense in depth (A3-5): descending proofs WITH a legitimate bootstrap-created system line', async (ctx) => {
    if (!bootstrapConfigured) {
      warnBootstrapSkip('the descending A3-5 proofs (is_system 1->0 and DELETE refusal)');
      ctx.skip();
      return;
    }
    // The system line is created by the LEGITIMATE mechanism only (the bootstrap
    // identity connection — the trigger refuses everything else; no bypass, no forged
    // INSERT, no trigger tampering).
    const roles = createMysqlSystemRoleStore(bh());
    const role = (await roles.findSystemRole()) ?? (await roles.createSystemRole('super-admin', Date.now()));
    expect(role.isSystem).toBe(true);
    // anti-promotion DESCENDING: the system line can never be demoted
    await expect(dbh().raw('UPDATE roles SET is_system = 0 WHERE is_system = 1')).rejects.toThrow();
    // the system line can never be deleted (B1)
    await expect(dbh().raw('DELETE FROM roles WHERE is_system = 1')).rejects.toThrow();
    // the line survived both refusals
    const still = await dbh()('roles').where('is_system', 1);
    expect(still).toHaveLength(1);
  });
});
