/**
 * The in-memory REFERENCE of the Authorization contract (U3): the single place where
 * every guarantee reads without SQL. The MySQL adapter implements the same behaviors
 * transactionally; the shared conformance suite runs against both.
 *
 * The critical section is represented by `runGuarded` (the anchor is acquired FIRST, the
 * work runs inside it) — in memory the process is sequential, which gives the same
 * serialization semantics.
 */

import {
  adminHolderIds,
  can as decideCan,
  effectivePermissions as computeEffective,
  isKnownPermission,
  type AuthorizationStatus,
  type Group,
  type Role,
  type UserAuthorizationView,
} from '@/core/authorization';
import type { MemoryUserStore } from './userRepository';
import { newGroupId, newRoleId } from '../../authorization/authorizationId';
import { AuthorizationError, type GuardedTransactionScope } from '../../authorization/ports';
import type { AuthorizationMutationPort, AuthorizationPort } from '../../authorization/mutationPorts';
import type { SystemRoleStore } from '../../authorization/systemRolePort';

const iso = (ms: number): string => new Date(ms).toISOString();

interface RoleRow extends Role {
  permissionIds: string[];
}

export interface MemoryAuthorizationStore {
  now: () => number;
  roles: Map<string, RoleRow>;
  groups: Map<string, Group>;
  rolePermissions: Map<string, string[]>; // roleId → permission ids
  userRoles: Map<string, string[]>; // userId → role ids
  userGroups: Map<string, string[]>; // userId → group ids
  groupRoles: Map<string, string[]>; // groupId → role ids
}

export function createMemoryAuthorizationStore(now: () => number = Date.now): MemoryAuthorizationStore {
  return {
    now,
    roles: new Map(),
    groups: new Map(),
    rolePermissions: new Map(),
    userRoles: new Map(),
    userGroups: new Map(),
    groupRoles: new Map(),
  };
}

const roleToPublic = (row: RoleRow): Role => ({
  roleId: row.roleId,
  name: row.name,
  isSystem: row.isSystem,
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** Builds the Authorization view from the memory state + the U1 user store (user status). */
function loadView(store: MemoryAuthorizationStore, users: MemoryUserStore, userId: string): UserAuthorizationView | null {
  const user = users.users.get(userId);
  if (!user) return null;
  const roleIdsOf = (ids: string[]) =>
    (ids ?? []).map((roleId) => {
      const row = store.roles.get(roleId);
      return {
        roleId,
        roleStatus: (row?.status ?? 'active') as AuthorizationStatus,
        isSystem: row?.isSystem ?? false,
        permissions: [...(store.rolePermissions.get(roleId) ?? [])],
      };
    });
  return {
    userId,
    userStatus: user.status,
    roles: roleIdsOf(store.userRoles.get(userId) ?? []),
    groups: (store.userGroups.get(userId) ?? []).map((groupId) => {
      const groupRow = store.groups.get(groupId);
      return {
        groupId,
        groupStatus: (groupRow?.status ?? 'active') as AuthorizationStatus,
        roles: roleIdsOf(store.groupRoles.get(groupId) ?? []),
      };
    }),
  };
}

export function countActiveAdminHoldersMemory(store: MemoryAuthorizationStore, users: MemoryUserStore): number {
  return adminHolderIds(
    [...users.users.keys()].map((userId) => loadView(store, users, userId) as UserAuthorizationView)
  ).length;
}

function requireRole(store: MemoryAuthorizationStore, roleId: string): RoleRow {
  const row = store.roles.get(roleId);
  if (!row) throw new AuthorizationError('unknown-role');
  return row;
}

function requireGroup(store: MemoryAuthorizationStore, groupId: string): Group {
  const row = store.groups.get(groupId);
  if (!row) throw new AuthorizationError('unknown-group');
  return row;
}

function requireKnownPermission(permissionId: string): void {
  if (!isKnownPermission(permissionId)) throw new AuthorizationError('unknown-permission');
}

function mutations(store: MemoryAuthorizationStore): AuthorizationMutationPort {
  return {
    async createRole(name: string, permissionIds: string[], now: number) {
      const taken = [...store.roles.values()].some((row) => row.name === name);
      if (taken) throw new AuthorizationError('role-name-taken');
      for (const permissionId of permissionIds) requireKnownPermission(permissionId);
      const roleId = newRoleId((id) => store.roles.has(id));
      const row: RoleRow = {
        roleId,
        name,
        isSystem: false, // the ONLY write path for is_system is the SystemRoleStore
        status: 'active',
        createdAt: iso(now),
        updatedAt: iso(now),
        permissionIds: [...permissionIds],
      };
      store.roles.set(roleId, row);
      store.rolePermissions.set(roleId, [...permissionIds]);
      return roleToPublic(row);
    },
    async getRole(roleId: string) {
      const row = store.roles.get(roleId);
      return row ? roleToPublic(row) : null;
    },
    async getRoleByName(name: string) {
      const row = [...store.roles.values()].find((r) => r.name === name);
      return row ? roleToPublic(row) : null;
    },
    async listRoles() {
      return [...store.roles.values()].map(roleToPublic);
    },
    async setRoleStatus(roleId: string, to: AuthorizationStatus, now: number) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role');
      row.status = to;
      row.updatedAt = iso(now);
      return roleToPublic(row);
    },
    async deleteRole(roleId: string) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role');
      if (await this.isRoleInUse(roleId)) throw new AuthorizationError('role-in-use');
      store.roles.delete(roleId);
      store.rolePermissions.delete(roleId);
    },
    async grantRolePermission(roleId: string, permissionId: string, now: number) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role');
      requireKnownPermission(permissionId);
      const ids = store.rolePermissions.get(roleId) ?? [];
      if (!ids.includes(permissionId)) {
        store.rolePermissions.set(roleId, [...ids, permissionId]);
        row.updatedAt = iso(now);
      }
    },
    async revokeRolePermission(roleId: string, permissionId: string) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role');
      requireKnownPermission(permissionId);
      const ids = store.rolePermissions.get(roleId) ?? [];
      if (ids.includes(permissionId)) {
        store.rolePermissions.set(roleId, ids.filter((id) => id !== permissionId));
        row.updatedAt = iso(store.now());
      }
    },
    async permissionsOfRole(roleId: string) {
      requireRole(store, roleId);
      return [...(store.rolePermissions.get(roleId) ?? [])];
    },
    async isRoleInUse(roleId: string) {
      requireRole(store, roleId);
      for (const ids of store.userRoles.values()) if (ids.includes(roleId)) return true;
      for (const ids of store.groupRoles.values()) if (ids.includes(roleId)) return true;
      return false;
    },
    async createGroup(name: string, now: number) {
      const taken = [...store.groups.values()].some((row) => row.name === name);
      if (taken) throw new AuthorizationError('group-name-taken');
      const groupId = newGroupId((id) => store.groups.has(id));
      const row: Group = {
        groupId,
        name,
        status: 'active',
        createdAt: iso(now),
        updatedAt: iso(now),
      };
      store.groups.set(groupId, row);
      return row;
    },
    async getGroup(groupId: string) {
      return store.groups.get(groupId) ?? null;
    },
    async getGroupByName(name: string) {
      return [...store.groups.values()].find((g) => g.name === name) ?? null;
    },
    async listGroups() {
      return [...store.groups.values()];
    },
    async setGroupStatus(groupId: string, to: AuthorizationStatus, now: number) {
      const row = requireGroup(store, groupId);
      row.status = to;
      row.updatedAt = iso(now);
      return row;
    },
    async deleteGroup(groupId: string) {
      requireGroup(store, groupId);
      if (await this.isGroupInUse(groupId)) throw new AuthorizationError('group-in-use');
      store.groups.delete(groupId);
      store.groupRoles.delete(groupId);
    },
    async addRoleToGroup(groupId: string, roleId: string, now: number) {
      requireGroup(store, groupId);
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role'); // no group carries it
      const ids = store.groupRoles.get(groupId) ?? [];
      if (!ids.includes(roleId)) {
        store.groupRoles.set(groupId, [...ids, roleId]);
        row.updatedAt = iso(now);
      }
    },
    async removeRoleFromGroup(groupId: string, roleId: string) {
      requireGroup(store, groupId);
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role');
      const ids = store.groupRoles.get(groupId) ?? [];
      if (ids.includes(roleId)) store.groupRoles.set(groupId, ids.filter((id) => id !== roleId));
    },
    async rolesOfGroup(groupId: string) {
      requireGroup(store, groupId);
      return (store.groupRoles.get(groupId) ?? []).map((roleId) => {
        const row = store.roles.get(roleId);
        return { roleId, roleStatus: (row?.status ?? 'active') as AuthorizationStatus };
      });
    },
    async isGroupInUse(groupId: string) {
      requireGroup(store, groupId);
      for (const ids of store.userGroups.values()) if (ids.includes(groupId)) return true;
      return false;
    },
    async grantUserRole(userId: string, roleId: string, now: number) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role'); // bootstrap-only grant
      const ids = store.userRoles.get(userId) ?? [];
      if (!ids.includes(roleId)) {
        store.userRoles.set(userId, [...ids, roleId]);
        row.updatedAt = iso(now);
      }
    },
    async revokeUserRole(userId: string, roleId: string) {
      const row = requireRole(store, roleId);
      if (row.isSystem) throw new AuthorizationError('system-role'); // exceptional procedure only
      const ids = store.userRoles.get(userId) ?? [];
      if (ids.includes(roleId)) store.userRoles.set(userId, ids.filter((id) => id !== roleId));
    },
    async joinUserGroup(userId: string, groupId: string, _now: number) {
      requireGroup(store, groupId);
      const ids = store.userGroups.get(userId) ?? [];
      if (!ids.includes(groupId)) store.userGroups.set(userId, [...ids, groupId]);
    },
    async leaveUserGroup(userId: string, groupId: string) {
      requireGroup(store, groupId);
      const ids = store.userGroups.get(userId) ?? [];
      if (ids.includes(groupId)) store.userGroups.set(userId, ids.filter((id) => id !== groupId));
    },
    async hasUserRole(userId: string, roleId: string) {
      return (store.userRoles.get(userId) ?? []).includes(roleId);
    },
    async isUserInGroup(userId: string, groupId: string) {
      return (store.userGroups.get(userId) ?? []).includes(groupId);
    },
  };
}

/** The read + mutation port over the memory state. The `users` store supplies the user
 *  existence and status (U1 dependency, read-only). */
export function createMemoryAuthorizationPort(
  store: MemoryAuthorizationStore,
  users: MemoryUserStore
): AuthorizationPort & { critical: { runGuarded: <T>(work: (tx: GuardedTransactionScope) => Promise<T>) => Promise<T> } } {
  return {
    ...mutations(store),
    async loadUserAuthorization(userId: string) {
      return Promise.resolve(loadView(store, users, userId));
    },
    async effectivePermissionsFor(userId: string) {
      const view = loadView(store, users, userId);
      if (!view) return [];
      return computeEffective(view);
    },
    async can(userId: string, permissionId: string) {
      const view = loadView(store, users, userId);
      if (!view) return false;
      return decideCan(view, permissionId);
    },
    critical: {
      // The anchor is conceptually acquired first; the process is sequential, so the
      // serialization semantics match the MySQL implementation exactly. The memory world
      // rolls back on ANY thrown error — the same atomicity the transaction gives on
      // MySQL (nothing partial survives a failed guarded mutation).
      async runGuarded<T>(work: (tx: GuardedTransactionScope) => Promise<T>) {
        const snapshot = {
          roles: new Map([...store.roles].map(([k, row]) => [k, { ...row }])),
          groups: new Map([...store.groups].map(([k, row]) => [k, { ...row }])),
          rolePermissions: new Map([...store.rolePermissions].map(([k, v]) => [k, [...v]])),
          userRoles: new Map([...store.userRoles].map(([k, v]) => [k, [...v]])),
          userGroups: new Map([...store.userGroups].map(([k, v]) => [k, [...v]])),
          groupRoles: new Map([...store.groupRoles].map(([k, v]) => [k, [...v]])),
        };
        try {
          const tx: GuardedTransactionScope = {
            loadUserAuthorization: (userId: string) => Promise.resolve(loadView(store, users, userId)),
            countActiveAdminHolders: () => Promise.resolve(countActiveAdminHoldersMemory(store, users)),
            mutations: mutations(store),
          };
          return await work(tx);
        } catch (error) {
          store.roles = new Map([...snapshot.roles].map(([k, row]) => [k, { ...row }]));
          store.groups = new Map([...snapshot.groups].map(([k, row]) => [k, { ...row }]));
          store.rolePermissions = new Map(snapshot.rolePermissions);
          store.userRoles = new Map(snapshot.userRoles);
          store.userGroups = new Map(snapshot.userGroups);
          store.groupRoles = new Map(snapshot.groupRoles);
          throw error;
        }
      },
    },
  };
}

/** The privileged system-role port (memory): the ONLY write path for `is_system`. */
export function createMemorySystemRoleStore(
  store: MemoryAuthorizationStore
): SystemRoleStore {
  return {
    async findSystemRole(_within?: unknown) {
      const row = [...store.roles.values()].find((r) => r.isSystem);
      return row ? roleToPublic(row) : null;
    },
    async createSystemRole(name: string, now: number, _within?: unknown) {
      const nameTaken = [...store.roles.values()].some((row) => row.name === name);
      if (nameTaken) throw new AuthorizationError('role-name-taken');
      const roleId = newRoleId((id) => store.roles.has(id));
      const row: RoleRow = {
        roleId,
        name,
        isSystem: true,
        status: 'active',
        createdAt: iso(now),
        updatedAt: iso(now),
        permissionIds: [],
      };
      store.roles.set(roleId, row);
      store.rolePermissions.set(roleId, []);
      return roleToPublic(row);
    },
    async attachSystemRoleToUser(userId: string, roleId: string, _now: number, _within?: unknown) {
      const row = store.roles.get(roleId);
      if (!row || !row.isSystem) throw new AuthorizationError('system-role');
      const ids = store.userRoles.get(userId) ?? [];
      if (!ids.includes(roleId)) store.userRoles.set(userId, [...ids, roleId]);
    },
  };
}
