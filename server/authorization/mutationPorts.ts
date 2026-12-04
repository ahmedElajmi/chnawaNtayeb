/**
 * The Authorization MUTATION ports (U3) — NOT re-exported by any public entry; the
 * transactional authorization service and the adapters are their only consumers.
 * Method names are pairwise distinct across the three repositories so the composed
 * surface is a plain interface.
 *
 * Contract notes (validated design):
 * - the adapters never perform authorization decisions — every mutation is driven by the
 *   service, inside the critical section (anchor first);
 * - the system role is NEVER touched by these ports beyond reads: the adapters carry no
 *   write path for `is_system` (creation happens only through `SystemRoleStore`, inside
 *   the bootstrap composition); the system refusals (`system-role`) live in the adapters
 *   as defense in depth behind the service's own checks;
 * - deletion guards (`role-in-use`, `group-in-use`) are enforced by the adapters as
 *   defense in depth behind the service's own checks;
 * - engine specifics (locking, upsert syntax, timeout settings) stay in the adapters.
 */

import type { AuthorizationStatus, Group, Role } from '@/core/authorization';

/** Roles: create / read / status / permissions / delete. The system role is immutable:
 *  `setRoleStatus`, `deleteRole`, `grantRolePermission`, `revokeRolePermission` refuse
 *  it (`system-role`). */
export interface RoleRepository {
  createRole(name: string, permissionIds: string[], now: number): Promise<Role>;
  getRole(roleId: string): Promise<Role | null>;
  getRoleByName(name: string): Promise<Role | null>;
  listRoles(): Promise<Role[]>;
  setRoleStatus(roleId: string, to: AuthorizationStatus, now: number): Promise<Role | null>;
  deleteRole(roleId: string): Promise<void>;
  grantRolePermission(roleId: string, permissionId: string, now: number): Promise<void>;
  revokeRolePermission(roleId: string, permissionId: string): Promise<void>;
  permissionsOfRole(roleId: string): Promise<string[]>;
  /** True when any `user_roles` or `group_roles` row references the role. */
  isRoleInUse(roleId: string): Promise<boolean>;
}

/** Groups: create / read / status / roles / delete. The system role cannot join a group
 *  (the adapter refuses it as defense in depth behind the service). */
export interface GroupRepository {
  createGroup(name: string, now: number): Promise<Group>;
  getGroup(groupId: string): Promise<Group | null>;
  getGroupByName(name: string): Promise<Group | null>;
  listGroups(): Promise<Group[]>;
  setGroupStatus(groupId: string, to: AuthorizationStatus, now: number): Promise<Group | null>;
  deleteGroup(groupId: string): Promise<void>;
  addRoleToGroup(groupId: string, roleId: string, now: number): Promise<void>;
  removeRoleFromGroup(groupId: string, roleId: string): Promise<void>;
  rolesOfGroup(groupId: string): Promise<Array<{ roleId: string; roleStatus: AuthorizationStatus }>>;
  /** True when any `user_groups` row references the group. */
  isGroupInUse(groupId: string): Promise<boolean>;
}

/** User assignments: grants (role / group) and revocations. Granting the system role is
 *  refused by the adapters as defense in depth (bootstrap-only); the last-admin guard is
 *  the service's business, inside the critical section. Revoking the system-role
 *  assignment is refused too (A3-19 — the exceptional procedure is a future GO). */
export interface UserAssignmentRepository {
  grantUserRole(userId: string, roleId: string, now: number): Promise<void>;
  revokeUserRole(userId: string, roleId: string): Promise<void>;
  joinUserGroup(userId: string, groupId: string, now: number): Promise<void>;
  leaveUserGroup(userId: string, groupId: string): Promise<void>;
  hasUserRole(userId: string, roleId: string): Promise<boolean>;
  isUserInGroup(userId: string, groupId: string): Promise<boolean>;
}

/** The full mutable surface, composed for the service. */
export interface AuthorizationMutationPort
  extends RoleRepository,
    GroupRepository,
    UserAssignmentRepository {}

/** The combined port the adapters build (read + mutation) — internal to the service and
 *  the composition; ordinary consumers only ever see `AuthorizationReadPort`. */
export type AuthorizationPort = import('./ports').AuthorizationReadPort & AuthorizationMutationPort;
