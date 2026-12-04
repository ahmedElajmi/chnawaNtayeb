/**
 * The Authorization service (U3): the SINGLE path of every Authorization mutation.
 *
 * Sequence of every mutation (validated design, § 8 of the evolution doc):
 *   1. open the guarded transaction — the anchor `authorization_guard` is acquired FIRST
 *      (the adapters fail closed when it is missing, unreachable or times out);
 *   2. verify the ACTOR inside the critical section (`can(actor, 'authorization.manage')`
 *      — no TOCTOU: a concurrent revocation of the actor's own grants is visible);
 *   3. verify the invariants (existence, system-role refusals, uniqueness pre-checks);
 *   4. apply the mutation through the mutable port;
 *   5. when the mutation can SHRINK the effective holder set, count the active effective
 *      holders of `authorization.manage` — zero ⇒ `last-admin` ⇒ rollback;
 *   6. commit — or the thrown error rolls everything back.
 *
 * Every mutating function takes an explicit actor; no mutation exists without it. The
 * read functions (`can`, `effectivePermissionsFor`) never take the anchor.
 */

import type { UserAuthorizationView } from '@/core/authorization';
import { ADMIN_PERMISSION, can as decideCan, isKnownPermission } from '@/core/authorization';
import type { UserRepository } from '../user/userRepository';
import {
  AuthorizationError,
  type AuthorizationCriticalSection,
  type GuardedTransactionScope,
} from './ports';
import type { AuthorizationPort } from './mutationPorts';

export interface AuthorizationDeps {
  users: UserRepository; // user existence checks (U1 port, read-only)
  port: AuthorizationPort;
  critical: AuthorizationCriticalSection;
  now?: () => number;
}

const nowOf = (deps: AuthorizationDeps): number => deps.now?.() ?? Date.now();

/** Opens the critical section, verifies the actor, then runs the work. The scope exposes
 *  in-transaction reads (post-anchor snapshot). */
async function guardedAsAdmin<T>(
  deps: AuthorizationDeps,
  actorUserId: string,
  work: (tx: GuardedTransactionScope, actor: UserAuthorizationView) => Promise<T>
): Promise<T> {
  if (typeof actorUserId !== 'string' || actorUserId.length === 0) {
    throw new AuthorizationError('forbidden', 'missing actor');
  }
  return deps.critical.runGuarded(async (tx) => {
    const actor = await tx.loadUserAuthorization(actorUserId);
    if (!actor) throw new AuthorizationError('forbidden', 'unknown actor');
    if (!decideCan(actor, ADMIN_PERMISSION)) throw new AuthorizationError('forbidden');
    return work(tx, actor);
  });
}

/** Runs the work, then enforces the last-admin invariant on the post-mutation state. */
async function guardedShrinking<T>(
  deps: AuthorizationDeps,
  actorUserId: string,
  work: (tx: GuardedTransactionScope) => Promise<T>
): Promise<T> {
  return guardedAsAdmin(deps, actorUserId, async (tx) => {
    const result = await work(tx);
    const holders = await tx.countActiveAdminHolders();
    if (holders === 0) throw new AuthorizationError('last-admin');
    return result;
  });
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export async function createRole(
  deps: AuthorizationDeps,
  actorUserId: string,
  input: { name: string; permissions?: string[] }
): Promise<import('@/core/authorization').Role> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0 || name.length > 64) {
    throw new AuthorizationError('invalid-input', 'name');
  }
  const permissions = input.permissions ?? [];
  for (const permissionId of permissions) {
    if (!isKnownPermission(permissionId)) throw new AuthorizationError('unknown-permission');
  }
  return guardedAsAdmin(deps, actorUserId, async (tx) => {
    const existing = await tx.mutations.getRoleByName(name);
    if (existing) throw new AuthorizationError('role-name-taken');
    return tx.mutations.createRole(name, permissions, nowOf(deps));
  });
}

export async function disableRole(deps: AuthorizationDeps, actorUserId: string, roleId: string): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role');
    await tx.mutations.setRoleStatus(roleId, 'disabled', nowOf(deps));
  });
}

export async function enableRole(deps: AuthorizationDeps, actorUserId: string, roleId: string): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // immutable line
    await tx.mutations.setRoleStatus(roleId, 'active', nowOf(deps));
  });
}

export async function deleteRole(deps: AuthorizationDeps, actorUserId: string, roleId: string): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role');
    if (await tx.mutations.isRoleInUse(roleId)) throw new AuthorizationError('role-in-use');
    await tx.mutations.deleteRole(roleId);
  });
}

export async function grantPermission(
  deps: AuthorizationDeps,
  actorUserId: string,
  roleId: string,
  permissionId: string
): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // nothing to grant: it owns the registry
    if (!isKnownPermission(permissionId)) throw new AuthorizationError('unknown-permission');
    await tx.mutations.grantRolePermission(roleId, permissionId, nowOf(deps));
  });
}

export async function revokePermission(
  deps: AuthorizationDeps,
  actorUserId: string,
  roleId: string,
  permissionId: string
): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role');
    if (!isKnownPermission(permissionId)) throw new AuthorizationError('unknown-permission');
    await tx.mutations.revokeRolePermission(roleId, permissionId);
  });
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export async function createGroup(
  deps: AuthorizationDeps,
  actorUserId: string,
  input: { name: string }
): Promise<import('@/core/authorization').Group> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0 || name.length > 64) {
    throw new AuthorizationError('invalid-input', 'name');
  }
  return guardedAsAdmin(deps, actorUserId, async (tx) => {
    const existing = await tx.mutations.getGroupByName(name);
    if (existing) throw new AuthorizationError('group-name-taken');
    return tx.mutations.createGroup(name, nowOf(deps));
  });
}

export async function disableGroup(deps: AuthorizationDeps, actorUserId: string, groupId: string): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const group = await tx.mutations.getGroup(groupId);
    if (!group) throw new AuthorizationError('unknown-group');
    await tx.mutations.setGroupStatus(groupId, 'disabled', nowOf(deps));
  });
}

export async function enableGroup(deps: AuthorizationDeps, actorUserId: string, groupId: string): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    const group = await tx.mutations.getGroup(groupId);
    if (!group) throw new AuthorizationError('unknown-group');
    await tx.mutations.setGroupStatus(groupId, 'active', nowOf(deps));
  });
}

export async function deleteGroup(deps: AuthorizationDeps, actorUserId: string, groupId: string): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const group = await tx.mutations.getGroup(groupId);
    if (!group) throw new AuthorizationError('unknown-group');
    if (await tx.mutations.isGroupInUse(groupId)) throw new AuthorizationError('group-in-use');
    await tx.mutations.deleteGroup(groupId);
  });
}

export async function addRoleToGroup(
  deps: AuthorizationDeps,
  actorUserId: string,
  groupId: string,
  roleId: string
): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    if (!(await tx.mutations.getGroup(groupId))) throw new AuthorizationError('unknown-group');
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // no group carries it
    await tx.mutations.addRoleToGroup(groupId, roleId, nowOf(deps));
  });
}

export async function removeRoleFromGroup(
  deps: AuthorizationDeps,
  actorUserId: string,
  groupId: string,
  roleId: string
): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    if (!(await tx.mutations.getGroup(groupId))) throw new AuthorizationError('unknown-group');
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // can never be in a group
    await tx.mutations.removeRoleFromGroup(groupId, roleId);
  });
}

// ---------------------------------------------------------------------------
// User assignments
// ---------------------------------------------------------------------------

export async function grantRoleToUser(
  deps: AuthorizationDeps,
  actorUserId: string,
  userId: string,
  roleId: string
): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    if (!(await tx.loadUserAuthorization(userId))) throw new AuthorizationError('unknown-user');
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // bootstrap-only grant
    await tx.mutations.grantUserRole(userId, roleId, nowOf(deps));
  });
}

export async function revokeRoleFromUser(
  deps: AuthorizationDeps,
  actorUserId: string,
  userId: string,
  roleId: string
): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    const role = await tx.mutations.getRole(roleId);
    if (!role) throw new AuthorizationError('unknown-role');
    if (role.isSystem) throw new AuthorizationError('system-role'); // A3-19: exceptional procedure only
    await tx.mutations.revokeUserRole(userId, roleId);
  });
}

export async function addUserToGroup(
  deps: AuthorizationDeps,
  actorUserId: string,
  userId: string,
  groupId: string
): Promise<void> {
  await guardedAsAdmin(deps, actorUserId, async (tx) => {
    if (!(await tx.loadUserAuthorization(userId))) throw new AuthorizationError('unknown-user');
    if (!(await tx.mutations.getGroup(groupId))) throw new AuthorizationError('unknown-group');
    await tx.mutations.joinUserGroup(userId, groupId, nowOf(deps));
  });
}

export async function removeUserFromGroup(
  deps: AuthorizationDeps,
  actorUserId: string,
  userId: string,
  groupId: string
): Promise<void> {
  await guardedShrinking(deps, actorUserId, async (tx) => {
    if (!(await tx.mutations.getGroup(groupId))) throw new AuthorizationError('unknown-group');
    await tx.mutations.leaveUserGroup(userId, groupId);
  });
}

// ---------------------------------------------------------------------------
// Reads (no anchor, coherent snapshot, no cache)
// ---------------------------------------------------------------------------

export function effectivePermissionsFor(deps: AuthorizationDeps, userId: string): Promise<string[]> {
  return deps.port.effectivePermissionsFor(userId);
}

export function canUser(deps: AuthorizationDeps, userId: string, permissionId: unknown): Promise<boolean> {
  return deps.port.can(userId, permissionId);
}

/** Internal: count the active effective administrators (used by the tests and the
 *  bootstrap guard). Read-only, coherent snapshot. */
export function countActiveAdmins(deps: AuthorizationDeps): Promise<number> {
  return deps.critical.runGuarded((tx) => tx.countActiveAdminHolders());
}
