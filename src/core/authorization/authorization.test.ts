import { describe, expect, it } from 'vitest';
import {
  ADMIN_PERMISSION,
  ALL_PERMISSIONS,
  UNLOCK_ACCOUNT_PERMISSION,
  adminHolderIds,
  can,
  effectivePermissions,
  isActiveAdminHolder,
  isKnownPermission,
  isValidPermissionId,
  type GroupAssignmentView,
  type RoleAssignmentView,
  type UserAuthorizationView,
} from './index';

const role = (partial: Partial<RoleAssignmentView> & { roleId: string }): RoleAssignmentView => ({
  roleStatus: 'active',
  isSystem: false,
  permissions: [],
  ...partial,
});
const group = (partial: Partial<GroupAssignmentView> & { groupId: string }): GroupAssignmentView => ({
  groupStatus: 'active',
  roles: [],
  ...partial,
});
const view = (partial: Partial<UserAuthorizationView> & { userId: string }): UserAuthorizationView => ({
  userStatus: 'active',
  roles: [],
  groups: [],
  ...partial,
});

describe('permission registry (A3-7)', () => {
  it('accepts canonical ids and rejects malformed shapes', () => {
    expect(isValidPermissionId('authorization.manage')).toBe(true);
    expect(isValidPermissionId('authentication.accounts.unlock')).toBe(true);
    expect(isValidPermissionId('Authorization.Manage')).toBe(false); // case-sensitive
    expect(isValidPermissionId('authorization')).toBe(false); // no action part
    expect(isValidPermissionId('.manage')).toBe(false);
    expect(isValidPermissionId('a.b.c')).toBe(true); // dotted domains stay canonical
    expect(isValidPermissionId(42)).toBe(false);
  });

  it('knows exactly the registry entries and nothing else', () => {
    expect(isKnownPermission('authorization.manage')).toBe(true);
    expect(isKnownPermission(ADMIN_PERMISSION)).toBe(true);
    expect(isKnownPermission('authorization.manageX')).toBe(false);
    expect(isKnownPermission('stock.write')).toBe(false);
    expect(ALL_PERMISSIONS).toContain(UNLOCK_ACCOUNT_PERMISSION);
  });
});

describe('effective permissions (deny-by-default)', () => {
  it('denies by default: no role, no permission', () => {
    expect(effectivePermissions(view({ userId: 'u-1' }))).toEqual([]);
    expect(can(view({ userId: 'u-1' }), ADMIN_PERMISSION)).toBe(false);
  });

  it('denies an INACTIVE user even with heavy grants (incl. system role)', () => {
    const disabled = view({
      userId: 'u-1',
      userStatus: 'disabled',
      roles: [role({ roleId: 'ROL_1', isSystem: true })],
    });
    expect(effectivePermissions(disabled)).toEqual([]);
    expect(can(disabled, ADMIN_PERMISSION)).toBe(false);
    expect(can(disabled, UNLOCK_ACCOUNT_PERMISSION)).toBe(false);
    for (const status of ['pending_verification', 'deleted'] as const) {
      expect(effectivePermissions(view({ userId: 'u-1', userStatus: status }))).toEqual([]);
    }
  });

  it('unions direct and group-carried permissions without duplicates', () => {
    const v = view({
      userId: 'u-1',
      roles: [role({ roleId: 'ROL_1', permissions: ['authentication.accounts.unlock'] })],
      groups: [group({ groupId: 'GRP_1', roles: [role({ roleId: 'ROL_2', permissions: [ADMIN_PERMISSION] })] })],
    });
    const effective = effectivePermissions(v);
    expect(effective).toHaveLength(2);
    expect(can(v, ADMIN_PERMISSION)).toBe(true);
    expect(can(v, UNLOCK_ACCOUNT_PERMISSION)).toBe(true);
  });

  it('filters unknown permission ids persisted in assignments (never granted implicitly)', () => {
    const v = view({
      userId: 'u-1',
      roles: [role({ roleId: 'ROL_1', permissions: ['legacy.ghost', ADMIN_PERMISSION] })],
    });
    expect(effectivePermissions(v)).toEqual([ADMIN_PERMISSION]);
    expect(can(v, 'legacy.ghost')).toBe(false);
  });

  it('disabled role or disabled group contributes NOTHING; re-enabling restores exactly', () => {
    const withDisabledRole = view({
      userId: 'u-1',
      roles: [role({ roleId: 'ROL_1', roleStatus: 'disabled', permissions: [ADMIN_PERMISSION] })],
    });
    expect(can(withDisabledRole, ADMIN_PERMISSION)).toBe(false);
    const withDisabledGroup = view({
      userId: 'u-1',
      groups: [group({ groupId: 'GRP_1', groupStatus: 'disabled', roles: [role({ roleId: 'ROL_2', permissions: [ADMIN_PERMISSION] })] })],
    });
    expect(can(withDisabledGroup, ADMIN_PERMISSION)).toBe(false);
    // an ACTIVE role inside a DISABLED group contributes nothing
    const enabledRole = view({
      userId: 'u-1',
      groups: [group({ groupId: 'GRP_1', groupStatus: 'disabled', roles: [role({ roleId: 'ROL_2', permissions: [ADMIN_PERMISSION] })] })],
    });
    expect(can(enabledRole, ADMIN_PERMISSION)).toBe(false);
    // re-enabling restores the exact same contribution
    expect(can(view({ ...withDisabledRole, roles: [role({ roleId: 'ROL_1', permissions: [ADMIN_PERMISSION] })] }), ADMIN_PERMISSION)).toBe(true);
    expect(can(view({ ...withDisabledGroup, groups: [group({ groupId: 'GRP_1', roles: [role({ roleId: 'ROL_2', permissions: [ADMIN_PERMISSION] })] })] }), ADMIN_PERMISSION)).toBe(true);
  });
});

describe('system role (A3-9, B1, A3-19)', () => {
  it('an ACTIVE system role confers the whole registry dynamically', () => {
    const v = view({ userId: 'u-1', roles: [role({ roleId: 'ROL_1', isSystem: true, permissions: [] })] });
    for (const permission of ALL_PERMISSIONS) expect(can(v, permission)).toBe(true);
    expect(can(v, 'stock.write')).toBe(false); // unknown ⇒ refused EVEN for the Super Admin
    expect(can(v, 'authorization.manageX')).toBe(false);
  });

  it('a DISABLED system role does not confer (the service refuses this state anyway)', () => {
    const v = view({ userId: 'u-1', roles: [role({ roleId: 'ROL_1', isSystem: true, roleStatus: 'disabled' })] });
    expect(can(v, ADMIN_PERMISSION)).toBe(false);
  });

  it('only the SYSTEM MARKER decides — an ordinary role with no permissions has no power; the view itself carries no name at all (name-independence is verified at the adapters, where rows carry names)', () => {
    const plain = view({ userId: 'u-1', roles: [role({ roleId: 'ROL_1', permissions: [] })] });
    expect(can(plain, ADMIN_PERMISSION)).toBe(false);
  });
});

describe('admin holders (last-admin guard)', () => {
  it('counts every ACTIVE effective holder, whatever the grant path', () => {
    const holders = [
      view({ userId: 'u-sys', roles: [role({ roleId: 'ROL_1', isSystem: true })] }),
      view({ userId: 'u-direct', roles: [role({ roleId: 'ROL_2', permissions: [ADMIN_PERMISSION] })] }),
      view({
        userId: 'u-group',
        groups: [group({ groupId: 'GRP_1', roles: [role({ roleId: 'ROL_3', permissions: [ADMIN_PERMISSION] })] })],
      }),
      view({ userId: 'u-inactive-sys', userStatus: 'disabled', roles: [role({ roleId: 'ROL_4', isSystem: true })] }),
      view({ userId: 'u-nobody' }),
    ];
    expect(adminHolderIds(holders)).toEqual(['u-sys', 'u-direct', 'u-group']);
    expect(isActiveAdminHolder(holders[3])).toBe(false);
  });
});
