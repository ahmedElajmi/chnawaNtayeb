/**
 * The SHARED conformity suite of the Authorization contract (U3): one behavioral
 * specification, executed against the memory reference (always) and against the real
 * MySQL adapter (gated on the MYSQL_* environment). The suite drives the SERVICE
 * exclusively (the single mutation path); the only direct-port writes are the FIXTURE
 * seeds (the first administrator, which the service cannot create by design — bootstrap
 * only).
 */

import type { User } from '@/core/user';
import { ADMIN_PERMISSION, UNLOCK_ACCOUNT_PERMISSION } from '@/core/authorization';
import { AuthorizationError, type AuthorizationErrorCode } from './ports';
import {
  addUserToGroup,
  addRoleToGroup,
  canUser,
  countActiveAdmins,
  createGroup,
  createRole,
  deleteGroup,
  deleteRole,
  disableGroup,
  disableRole,
  effectivePermissionsFor,
  enableGroup,
  enableRole,
  grantPermission,
  grantRoleToUser,
  removeRoleFromGroup,
  removeUserFromGroup,
  revokePermission,
  revokeRoleFromUser,
  type AuthorizationDeps,
} from './service';

type CodeOf = AuthorizationErrorCode | 'none';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const codeOf = async (run: () => Promise<unknown>): Promise<CodeOf> => {
  try {
    await run();
    return 'none';
  } catch (error) {
    if (error instanceof AuthorizationError) return error.code;
    throw error;
  }
};

export interface ConformityWorld {
  deps: AuthorizationDeps;
  /** A fixture user with status `active`; unique per call. */
  user(index: number): Promise<User>;
  /** FIXTURE seed (bypasses the service on purpose): an ordinary role carrying the given
   *  permission ids, granted to the user. Returns the role id. */
  seedRole(userId: string, permissions: string[], name: string): Promise<string>;
  /** Removes every fixture row (roles, groups, assignments). */
  cleanup(): Promise<void>;
  /** FIXTURE seed (bypasses the service): the system role, created through the
   *  PRIVILEGED port only — exercised by the system-role refusal tests. Returns
   *  'unavailable' when the adapter world has NO legitimate bootstrap identity (the
   *  SQL layer refuses any other) — the system-role tests then SKIP EXPLICITLY, with
   *  the reason logged (never a silent skip). */
  seedSystemRole(): Promise<'seeded' | 'unavailable'>;
  /** True when the system role can legitimately exist in this world. */
  systemRoleAvailable: boolean;
  /** True when an ACTIVE effective administrator exists OUTSIDE the fixtures (the real
   *  Super Admin, once the actual bootstrap has run). The last-admin guard scenarios
   *  that assume a world with NO such holder are then structurally unbuildable (the
   *  real attachment must never be touched) — those tests SKIP EXPLICITLY (documented,
   *  covered by the memory reference and the core logic tests). */
  hasRealActiveHolder: boolean;
}

export function authorizationConformity(build: () => ConformityWorld): void {
  let world: ConformityWorld;
  let admin: User;
  let bob: User;
  let carol: User;
  let adminRoleId = '';
  let unique = 0;

  const adminId = (): string => admin.userId;

  const makeAdmin = async (user: User): Promise<string> =>
    world.seedRole(user.userId, [ADMIN_PERMISSION], `conformity-admin-fixture-${unique++}`);

  beforeAll(async () => {
    world = build();
    admin = await world.user(0);
    bob = await world.user(1);
    carol = await world.user(2);
    adminRoleId = await makeAdmin(admin);
    await world.seedSystemRole();
  });
  afterAll(() => world.cleanup());

  describe('deny-by-default and the read surface', () => {
    it('refuses everything to a user with no assignment (unknown ids included)', async () => {
      expect(await effectivePermissionsFor(world.deps, bob.userId)).toEqual([]);
      expect(await canUser(world.deps, bob.userId, ADMIN_PERMISSION)).toBe(false);
      expect(await canUser(world.deps, bob.userId, 'unknown.thing')).toBe(false);
    });

    it('answers can/effective for an UNKNOWN user without error and with a refusal', async () => {
      expect(await effectivePermissionsFor(world.deps, 'u-ghost')).toEqual([]);
      expect(await canUser(world.deps, 'u-ghost', ADMIN_PERMISSION)).toBe(false);
    });
  });

  describe('the actor gate (every mutation carries an explicit actor)', () => {
    it('refuses a non-admin actor with `forbidden`', async () => {
      expect(await codeOf(() => createRole(world.deps, bob.userId, { name: 'bob-role' }))).toBe('forbidden');
      expect(await codeOf(() => createGroup(world.deps, bob.userId, { name: 'bob-group' }))).toBe('forbidden');
    });

    it('refuses an UNKNOWN actor with `forbidden` (fail-closed)', async () => {
      expect(await codeOf(() => createRole(world.deps, 'u-ghost', { name: 'ghost-role' }))).toBe('forbidden');
    });

    it('refuses an actor whose admin grant sits on a DISABLED role (status is re-read)', async () => {
      const roleId = await makeAdmin(bob);
      await world.deps.port.setRoleStatus(roleId, 'disabled', world.deps.now?.() ?? Date.now());
      expect(await codeOf(() => createRole(world.deps, bob.userId, { name: 'nope-role' }))).toBe('forbidden');
      await world.deps.port.setRoleStatus(roleId, 'active', world.deps.now?.() ?? Date.now());
      await world.deps.port.revokeUserRole(bob.userId, roleId);
    });
  });

  describe('roles', () => {
    it('creates a role with validated known permissions only', async () => {
      const role = await createRole(world.deps, adminId(), {
        name: 'conformity-manager',
        permissions: [UNLOCK_ACCOUNT_PERMISSION],
      });
      expect(role.isSystem).toBe(false);
      expect(role.status).toBe('active');
      expect(await codeOf(() => createRole(world.deps, adminId(), { name: 'conformity-manager' }))).toBe(
        'role-name-taken'
      );
      expect(await codeOf(() => createRole(world.deps, adminId(), { name: '' }))).toBe('invalid-input');
      expect(
        await codeOf(() => createRole(world.deps, adminId(), { name: 'conformity-x', permissions: ['legacy.ghost'] }))
      ).toBe('unknown-permission');
    });

    it('grants and revokes a permission; the union follows exactly', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-grant' });
      await world.deps.port.grantUserRole(bob.userId, role.roleId, world.deps.now?.() ?? Date.now());
      await grantPermission(world.deps, adminId(), role.roleId, UNLOCK_ACCOUNT_PERMISSION);
      expect(await canUser(world.deps, bob.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
      await revokePermission(world.deps, adminId(), role.roleId, UNLOCK_ACCOUNT_PERMISSION);
      expect(await canUser(world.deps, bob.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(false);
      // unknown permission: always refused (registry in code)
      expect(await codeOf(() => grantPermission(world.deps, adminId(), role.roleId, 'legacy.ghost'))).toBe(
        'unknown-permission'
      );
      expect(await codeOf(() => grantPermission(world.deps, adminId(), 'ROL_ghost', ADMIN_PERMISSION))).toBe(
        'unknown-role'
      );
      await world.deps.port.revokeUserRole(bob.userId, role.roleId);
      await deleteRole(world.deps, adminId(), role.roleId);
    });

    it('disables and re-enables a role: the contribution follows exactly', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-toggle', permissions: [UNLOCK_ACCOUNT_PERMISSION] });
      await world.deps.port.grantUserRole(bob.userId, role.roleId, world.deps.now?.() ?? Date.now());
      expect(await canUser(world.deps, bob.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
      await disableRole(world.deps, adminId(), role.roleId);
      expect(await canUser(world.deps, bob.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(false);
      await enableRole(world.deps, adminId(), role.roleId);
      expect(await canUser(world.deps, bob.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
      await world.deps.port.revokeUserRole(bob.userId, role.roleId);
      await deleteRole(world.deps, adminId(), role.roleId);
    });

    it('refuses to touch the system role from the service (immutable line, B1)', async (ctx) => {
      if (!world.systemRoleAvailable) {
        // DOCUMENTED skip (never silent): the SQL layer refuses any identity but the
        // bootstrap one (A3-5 trigger); without a bootstrap identity the system role
        // legitimately cannot exist. The refusal logic stays covered by the memory
        // reference and by the service's own checks.
        console.warn(
          '[conformity] SKIP (documented): system-role refusals need the bootstrap identity (MYSQL_BOOTSTRAP_USER/_PASSWORD); ' +
            'the A3-5 trigger forbids creating the line under any other identity — by design.'
        );
        ctx.skip();
        return;
      }
      const roleId = await makeAdmin(bob);
      // the fixture role is ordinary: these refusals target the SYSTEM role seeded below
      await world.deps.port.revokeUserRole(bob.userId, roleId);
      await deleteRole(world.deps, adminId(), roleId);
      const system = await world.deps.port.listRoles();
      const systemRole = system.find((r) => r.isSystem);
      if (!systemRole) throw new Error('the system role fixture is missing');
      expect(await codeOf(() => disableRole(world.deps, adminId(), systemRole.roleId))).toBe('system-role');
      expect(await codeOf(() => enableRole(world.deps, adminId(), systemRole.roleId))).toBe('system-role');
      expect(await codeOf(() => deleteRole(world.deps, adminId(), systemRole.roleId))).toBe('system-role');
      expect(await codeOf(() => grantPermission(world.deps, adminId(), systemRole.roleId, ADMIN_PERMISSION))).toBe(
        'system-role'
      );
      expect(await codeOf(() => revokePermission(world.deps, adminId(), systemRole.roleId, ADMIN_PERMISSION))).toBe(
        'system-role'
      );
      expect(await codeOf(() => revokeRoleFromUser(world.deps, adminId(), adminId(), systemRole.roleId))).toBe(
        'system-role'
      );
      expect(await codeOf(() => addRoleToGroup(world.deps, adminId(), 'GRP_ghost', systemRole.roleId))).toBe(
        'unknown-group' // the group existence is checked first (the system role can never join a group anyway)
      );
    });

    it('refuses to delete a role in use (`role-in-use`) and deletes an unused one', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-in-use' });
      await world.deps.port.grantUserRole(carol.userId, role.roleId, world.deps.now?.() ?? Date.now());
      expect(await codeOf(() => deleteRole(world.deps, adminId(), role.roleId))).toBe('role-in-use');
      await world.deps.port.revokeUserRole(carol.userId, role.roleId);
      await deleteRole(world.deps, adminId(), role.roleId);
      expect(await codeOf(() => deleteRole(world.deps, adminId(), 'ROL_ghost'))).toBe('unknown-role');
    });
  });

  describe('the last-admin guard', () => {
    it('rolls back a revocation that would leave ZERO active effective administrator', async (ctx) => {
      if (world.hasRealActiveHolder) {
        // DOCUMENTED skip (never silent): with a REAL Super Admin (outside the
        // fixtures) the world can no longer reach ZERO active administrators through
        // this revocation — the scenario needs a holder-free base, which is
        // structurally unbuildable without touching the real attachment (forbidden).
        // The guard logic stays covered by the memory reference and the core tests.
        console.warn('[conformity] SKIP (documented): last-admin zero-holder scenario needs no real active holder (post-bootstrap world).');
        ctx.skip();
        return;
      }
      const holdersBefore = await countActiveAdmins(world.deps);
      expect(holdersBefore).toBeGreaterThanOrEqual(1);
      // admin is the ONLY holder: removing its permission must roll back
      expect(await codeOf(() => revokePermission(world.deps, adminId(), adminRoleId, ADMIN_PERMISSION))).toBe(
        'last-admin'
      );
      // the permission SURVIVES (rollback, nothing partial)
      expect(await canUser(world.deps, adminId(), ADMIN_PERMISSION)).toBe(true);
    });

    it('refuses a role disable that would strand the last administrator', async (ctx) => {
      if (world.hasRealActiveHolder) {
        console.warn('[conformity] SKIP (documented): the stranding scenario needs no real active holder (post-bootstrap world) — covered by the memory reference.');
        ctx.skip();
        return;
      }
      expect(await codeOf(() => disableRole(world.deps, adminId(), adminRoleId))).toBe('last-admin');
      expect(await canUser(world.deps, adminId(), ADMIN_PERMISSION)).toBe(true);
    });

    it('a SECOND active administrator releases the guard (the revocation then succeeds)', async () => {
      const roleId = await makeAdmin(bob);
      // revoke from BOB: admin still holds → allowed
      await revokeRoleFromUser(world.deps, adminId(), bob.userId, roleId);
      expect(await canUser(world.deps, adminId(), ADMIN_PERMISSION)).toBe(true);
    });

    it('counts a GROUP-carried administrator as a holder (every grant path)', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-admin-via-group', permissions: [ADMIN_PERMISSION] });
      const group = await createGroup(world.deps, adminId(), { name: 'conformity-admin-group' });
      await addRoleToGroup(world.deps, adminId(), group.groupId, role.roleId);
      await addUserToGroup(world.deps, adminId(), bob.userId, group.groupId);
      expect(await canUser(world.deps, bob.userId, ADMIN_PERMISSION)).toBe(true);
      const holders = await countActiveAdmins(world.deps);
      expect(holders).toBeGreaterThanOrEqual(2); // admin + bob (via the group)
      // bob's group-carried admin rides on the group path too: disabling the group
      // cannot strand the LAST admin while `admin` still holds — it succeeds
      await disableGroup(world.deps, adminId(), group.groupId);
      expect(await canUser(world.deps, bob.userId, ADMIN_PERMISSION)).toBe(false);
      await enableGroup(world.deps, adminId(), group.groupId);
      await removeUserFromGroup(world.deps, adminId(), bob.userId, group.groupId);
      await deleteGroup(world.deps, adminId(), group.groupId);
      await deleteRole(world.deps, adminId(), role.roleId);
    });
  });

  describe('groups', () => {
    it('creates, renames nothing, disables, deletes — with stable refusals', async () => {
      const group = await createGroup(world.deps, adminId(), { name: 'conformity-group' });
      expect(await codeOf(() => createGroup(world.deps, adminId(), { name: 'conformity-group' }))).toBe(
        'group-name-taken'
      );
      expect(await codeOf(() => createGroup(world.deps, adminId(), { name: '' }))).toBe('invalid-input');
      await disableGroup(world.deps, adminId(), group.groupId);
      await enableGroup(world.deps, adminId(), group.groupId);
      expect(await codeOf(() => deleteGroup(world.deps, adminId(), 'GRP_ghost'))).toBe('unknown-group');
      await deleteGroup(world.deps, adminId(), group.groupId);
    });

    it('unions the group-carried permissions; a disabled group contributes nothing', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-group-role', permissions: [UNLOCK_ACCOUNT_PERMISSION] });
      const group = await createGroup(world.deps, adminId(), { name: 'conformity-group-2' });
      await addRoleToGroup(world.deps, adminId(), group.groupId, role.roleId);
      await addUserToGroup(world.deps, adminId(), carol.userId, group.groupId);
      expect(await canUser(world.deps, carol.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
      await disableGroup(world.deps, adminId(), group.groupId);
      expect(await canUser(world.deps, carol.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(false);
      await enableGroup(world.deps, adminId(), group.groupId);
      expect(await canUser(world.deps, carol.userId, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
      // the idempotence of the grants
      await addRoleToGroup(world.deps, adminId(), group.groupId, role.roleId);
      await addUserToGroup(world.deps, adminId(), carol.userId, group.groupId);
      expect(await effectivePermissionsFor(world.deps, carol.userId)).toHaveLength(1);
      // refusals
      expect(await codeOf(() => addRoleToGroup(world.deps, adminId(), group.groupId, 'ROL_ghost'))).toBe('unknown-role');
      expect(await codeOf(() => addRoleToGroup(world.deps, adminId(), 'GRP_ghost', role.roleId))).toBe('unknown-group');
      // a member makes the group in-use
      expect(await codeOf(() => deleteGroup(world.deps, adminId(), group.groupId))).toBe('group-in-use');
      // removals (idempotent) — the last-admin guard on the GROUP path is covered by
      // the dedicated block below
      await removeUserFromGroup(world.deps, adminId(), carol.userId, group.groupId);
      await removeRoleFromGroup(world.deps, adminId(), group.groupId, role.roleId);
      await removeRoleFromGroup(world.deps, adminId(), group.groupId, role.roleId); // idempotent
      await deleteGroup(world.deps, adminId(), group.groupId);
      await deleteRole(world.deps, adminId(), role.roleId);
    });
  });

  describe('user assignments', () => {
    it('grants and revokes a role with stable refusals and idempotence', async () => {
      const role = await createRole(world.deps, adminId(), { name: 'conformity-user-role' });
      await grantRoleToUser(world.deps, adminId(), carol.userId, role.roleId);
      await grantRoleToUser(world.deps, adminId(), carol.userId, role.roleId); // idempotent
      expect(await canUser(world.deps, carol.userId, ADMIN_PERMISSION)).toBe(false);
      expect(await codeOf(() => grantRoleToUser(world.deps, adminId(), carol.userId, 'ROL_ghost'))).toBe('unknown-role');
      expect(await codeOf(() => grantRoleToUser(world.deps, adminId(), 'u-ghost', role.roleId))).toBe('unknown-user');
      await revokeRoleFromUser(world.deps, adminId(), carol.userId, role.roleId);
      expect(await effectivePermissionsFor(world.deps, carol.userId)).toEqual([]);
      await deleteRole(world.deps, adminId(), role.roleId);
    });

    it('joins and leaves a group idempotently', async () => {
      const group = await createGroup(world.deps, adminId(), { name: 'conformity-group-3' });
      await addUserToGroup(world.deps, adminId(), carol.userId, group.groupId);
      await addUserToGroup(world.deps, adminId(), carol.userId, group.groupId); // idempotent
      expect(await codeOf(() => addUserToGroup(world.deps, adminId(), 'u-ghost', group.groupId))).toBe('unknown-user');
      await removeUserFromGroup(world.deps, adminId(), carol.userId, group.groupId);
      await deleteGroup(world.deps, adminId(), group.groupId);
    });
  });
}
