/**
 * The Authorization domain model (U3 — validated design). Roles, groups and assignments
 * are persisted; the permission catalogue lives ONLY in the code registry (§ A3-7). All
 * instants are ISO 8601 strings set by the server (UTC), as everywhere in the project.
 *
 * The view types below are what the read port loads (7 tables, one coherent snapshot)
 * and what the pure effective-permission calculation (§ effective) consumes.
 */

import type { Instant, UserStatusValue } from '../user/types';

/** Roles and groups share the same two-state lifecycle: active ⇄ disabled. Disabled
 *  elements keep their assignments but contribute to NO effective permission. */
export type AuthorizationStatus = 'active' | 'disabled';

export interface Role {
  roleId: string;
  /** Cosmetic only — NEVER a security identifier (the system marker is `isSystem`). */
  name: string;
  isSystem: boolean;
  status: AuthorizationStatus;
  createdAt: Instant;
  updatedAt: Instant;
}

export interface Group {
  groupId: string;
  name: string;
  status: AuthorizationStatus;
  createdAt: Instant;
  updatedAt: Instant;
}

/** Assignment of one permission (from the code registry) to one role. */
export interface RolePermissionRef {
  roleId: string;
  permissionId: string;
}

/** Direct assignment of one role to one user. */
export interface UserRoleRef {
  userId: string;
  roleId: string;
}

/** Assignment of one role to one group (the ONLY way groups carry permissions — no
 *  nested groups, by construction). */
export interface GroupRoleRef {
  groupId: string;
  roleId: string;
}

/** Membership of one user in one group. */
export interface UserGroupRef {
  userId: string;
  groupId: string;
}

/** One role as seen through the effective-permission computation. */
export interface RoleAssignmentView {
  roleId: string;
  roleStatus: AuthorizationStatus;
  isSystem: boolean;
  /** Permission ids from the persisted assignments (possibly unknown to the registry —
   *  the computation and `can()` filter them). */
  permissions: string[];
}

/** One group as seen through the effective-permission computation. */
export interface GroupAssignmentView {
  groupId: string;
  groupStatus: AuthorizationStatus;
  roles: Array<{ roleId: string; roleStatus: AuthorizationStatus; permissions: string[] }>;
}

/** The coherent Authorization view of one user, loaded by the read port (7 tables under
 *  ONE transaction snapshot) and consumed by the pure rules below. */
export interface UserAuthorizationView {
  userId: string;
  userStatus: UserStatusValue;
  roles: RoleAssignmentView[];
  groups: GroupAssignmentView[];
}
