/**
 * The MySQL adapter of the Authorization domain (U3) — the ONLY place where the
 * authorization SQL lives. The core rules (deny-by-default, union, unknown-id filtering,
 * system-role conferral) are executed by `src/core/authorization`: the adapter ONLY
 * assembles the `UserAuthorizationView` from the seven tables and delegates — parity
 * with the memory reference is structural, not re-implemented.
 *
 * The critical section (validated design § 8):
 * - the anchor `authorization_guard` FOR UPDATE is the FIRST statement of every guarded
 *   transaction; zero rows ⇒ fail-closed `storage-unavailable` (the guard row is created
 *   by migration 005);
 * - a missing/unreachable anchor or a lock timeout never degrades into an unguarded
 *   mutation: the transaction rolls back and the error surfaces;
 * - `withContentionBudget` retries deadlocks/lock-waits (every guarded mutation is
 *   validate-then-mutate and fully atomic in its transaction, so the retry is safe).
 *
 * The privileged system-role writes (is_system) live ONLY in this module's exported
 * helpers, consumed by the bootstrap composition (registration) and by the
 * `SystemRoleStore` implementation — nothing else writes `is_system` (the INSERT trigger
 * of migration 005 enforces the same rule in SQL).
 */

import type { Knex } from 'knex';
import {
  can as decideCan,
  effectivePermissions as computeEffective,
  type AuthorizationStatus,
  type Group,
  type Role,
  type UserAuthorizationView,
} from '@/core/authorization';
import { AuthorizationError, type GuardedTransactionScope } from '../../authorization/ports';
import { newGroupIdAsync, newRoleIdAsync } from '../../authorization/authorizationId';
import type { AuthorizationMutationPort, AuthorizationPort } from '../../authorization/mutationPorts';
import type { SystemRoleStore } from '../../authorization/systemRolePort';
import { classifySqlError, withContentionBudget } from './errors';

const ROLES = 'roles';
// GROUPS is a reserved word in MySQL 8 (window functions): knex quotes the plain name
// for the builder calls, the raw statements carry their own backticks.
const GROUPS = 'groups';
const GROUPS_RAW = '`groups`';

const dateOf = (now: number): Date => new Date(now);
const isoOf = (now: number): string => new Date(now).toISOString();

/** Reads the `is_system`/status flags as booleans/status unions. */
const systemOf = (raw: boolean | number): boolean => Number(raw) === 1;

// ---------------------------------------------------------------------------
// Privileged helpers (system-role writes + anchor) — exported for the bootstrap
// composition ONLY; they run inside the CALLER'S transaction.
// ---------------------------------------------------------------------------

/** The anchor: FIRST statement of every guarded transaction (also the bootstrap's). */
export async function acquireAuthorizationGuard(trx: Knex): Promise<void> {
  const rows = await trx.raw('SELECT guard_id FROM authorization_guard WHERE guard_id = 1 FOR UPDATE');
  if (Number(rows[0].length) === 0) {
    throw new AuthorizationError('storage-unavailable', 'authorization_guard row missing — apply migration 005');
  }
}

/** The active effective holder count of `authorization.manage` — one query, the exact
 *  model of `can()` (system role, direct roles, group-carried roles; all ACTIVE). */
export async function countActiveAdminHolders(conn: Knex | Knex.Transaction): Promise<number> {
  const rows = await conn.raw(
    `SELECT COUNT(DISTINCT u.user_id) AS n
     FROM users u
     WHERE u.status = 'active'
       AND (
         EXISTS (SELECT 1
                 FROM user_roles ur
                 JOIN ${ROLES} r ON r.role_id = ur.role_id
                 WHERE ur.user_id = u.user_id AND r.status = 'active' AND r.is_system = 1)
         OR EXISTS (SELECT 1
                 FROM user_roles ur
                 JOIN role_permissions rp ON rp.role_id = ur.role_id
                 JOIN ${ROLES} r ON r.role_id = ur.role_id
                 WHERE ur.user_id = u.user_id AND r.status = 'active' AND rp.permission_id = 'authorization.manage')
         OR EXISTS (SELECT 1
                 FROM user_groups ug
                 JOIN group_roles gr ON gr.group_id = ug.group_id
                 JOIN ${GROUPS_RAW} g ON g.group_id = gr.group_id AND g.status = 'active'
                 JOIN ${ROLES} r ON r.role_id = gr.role_id AND r.status = 'active'
                 JOIN role_permissions rp ON rp.role_id = gr.role_id
                 WHERE ug.user_id = u.user_id AND rp.permission_id = 'authorization.manage')
       )`
  );
  return Number(rows[0][0].n);
}

/** Finds the system role BY PROPERTY inside the caller's transaction. */
export async function findSystemRoleRow(conn: Knex | Knex.Transaction): Promise<Role | null> {
  const rows = await conn(ROLES).where('is_system', 1).limit(1).select('role_id', 'name', 'status', 'created_at', 'updated_at');
  const row = rows[0];
  if (!row) return null;
  return {
    roleId: row.role_id,
    name: row.name,
    isSystem: true,
    status: row.status as AuthorizationStatus,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * The A3-5 signal translation (MySQL-only, ZERO domain dependency): the migration-005
 * triggers SIGNAL SQLSTATE '45000' (errno 1644, ER_SIGNAL_EXCEPTION) and ALL of them
 * prefix their message with 'authorization: '. Only THIS exact combination maps to the
 * stable port code 'system-role' (the SQL layer expressing the same refusal the service
 * carries) — any OTHER 1644 (another trigger, another module) stays UNCLASSIFIED and
 * surfaces as a storage error, never blurred into a business refusal.
 */
export function translateA3_5Signal(error: unknown): AuthorizationError | null {
  const err = error as { errno?: number; code?: string; message?: string; sqlMessage?: string };
  const isSignal = err.errno === 1644 || err.code === 'ER_SIGNAL_EXCEPTION';
  const text = err.sqlMessage ?? err.message ?? '';
  if (isSignal && text.startsWith('authorization: ')) return new AuthorizationError('system-role', text);
  return null;
}

/** The privileged INSERT (is_system = 1): reserved for the bootstrap identity (SQL
 *  trigger) and called ONLY from the bootstrap composition. */
export async function insertSystemRoleRow(
  trx: Knex,
  name: string,
  now: number
): Promise<Role> {
  const { newRoleIdAsync: freshRoleIdAsync } = await import('../../authorization/authorizationId');
  const idTaken = async (candidate: string): Promise<boolean> =>
    (await trx(ROLES).where('role_id', candidate).limit(1)).length > 0;
  const roleId = await freshRoleIdAsync(idTaken);
  try {
    await trx(ROLES).insert({
      role_id: roleId,
      name,
      is_system: 1,
      status: 'active',
      created_at: dateOf(now),
      updated_at: dateOf(now),
    });
  } catch (error) {
    // The A3-5 trigger refused (identity is not the bootstrap one): a STABLE semantic
    // refusal, never a storage failure. The bootstrap composition surfaces it as-is.
    const refusal = translateA3_5Signal(error);
    if (refusal) throw refusal;
    if (classifySqlError(error) !== 'unique-conflict') throw error; // loud storage failure
    // The name is unique: a collision here is the re-read-by-property case of the
    // bootstrap.
    throw new AuthorizationError('role-name-taken');
  }
  return {
    roleId,
    name,
    isSystem: true,
    status: 'active',
    createdAt: isoOf(now),
    updatedAt: isoOf(now),
  };
}

/** The privileged attachment (user_roles row for the system role). */
export async function attachSystemRoleRow(
  trx: Knex,
  userId: string,
  roleId: string,
  now: number
): Promise<void> {
  const existing = await trx('user_roles').where({ user_id: userId, role_id: roleId }).limit(1);
  if (existing.length > 0) return; // idempotent
  await trx('user_roles').insert({ user_id: userId, role_id: roleId, created_at: dateOf(now) });
}

// ---------------------------------------------------------------------------
// The Authorization view assembly (READ)
// ---------------------------------------------------------------------------

async function loadView(conn: Knex | Knex.Transaction, userId: string): Promise<UserAuthorizationView | null> {
  const userRows = await conn('users').select('status').where('user_id', userId).limit(1);
  const user = userRows[0];
  if (!user) return null;

  const roleRows = await conn('user_roles as ur')
    .join(`${ROLES} as r`, 'r.role_id', 'ur.role_id')
    .where('ur.user_id', userId)
    .select('r.role_id', 'r.status', 'r.is_system');
  const roleIds = roleRows.map((row: { role_id: string }) => row.role_id);
  const permRows = roleIds.length
    ? await conn('role_permissions').whereIn('role_id', roleIds).select('role_id', 'permission_id')
    : [];

  const groupRows = await conn('user_groups as ug')
    .join(`${GROUPS} as g`, 'g.group_id', 'ug.group_id')
    .leftJoin('group_roles as gr', 'gr.group_id', 'ug.group_id')
    .leftJoin(`${ROLES} as r`, 'r.role_id', 'gr.role_id')
    .where('ug.user_id', userId)
    // explicit aliases: two `status` columns would collide in the mysql2 row objects
    .select('g.group_id', 'g.status as group_status', 'r.role_id', 'r.status as role_status');
  const groupIds = [...new Set(groupRows.map((row: { group_id: string }) => row.group_id))];
  const groupPermRows = groupIds.length
    ? await conn('group_roles as gr')
        .join('role_permissions as rp', 'rp.role_id', 'gr.role_id')
        .whereIn('gr.group_id', groupIds)
        .select('gr.group_id', 'rp.permission_id')
    : [];

  const permissionsOf = (roleId: string): string[] =>
    permRows.filter((row: { role_id: string }) => row.role_id === roleId).map((row: { permission_id: string }) => row.permission_id);

  return {
    userId,
    userStatus: user.status as UserAuthorizationView['userStatus'],
    roles: roleRows.map((row: { role_id: string; status: string; is_system: boolean | number }) => ({
      roleId: row.role_id,
      roleStatus: row.status as AuthorizationStatus,
      isSystem: systemOf(row.is_system),
      permissions: permissionsOf(row.role_id),
    })),
    groups: groupIds.map((groupId) => ({
      groupId,
      groupStatus: (
        groupRows.find((row: { group_id: string }) => row.group_id === groupId).group_status
      ) as AuthorizationStatus,
      roles: groupRows
        .filter((row: { group_id: string; role_id: string | null }) => row.group_id === groupId && row.role_id !== null)
        .map((row: { role_id: string; role_status: string | null }) => ({
          roleId: row.role_id,
          roleStatus: (row.role_status ?? 'active') as AuthorizationStatus,
          isSystem: systemOf(0),
          permissions: groupPermRows
            .filter((gp: { group_id: string }) => gp.group_id === groupId)
            .map((gp: { permission_id: string }) => gp.permission_id),
        })),
    })),
  };
}

// ---------------------------------------------------------------------------
// The port — the mutations are parameterized by the CONNECTION HANDLE: the shared
// `db` for the standalone surface (privileged fixtures/compositions), the transaction
// handle inside the critical section (every service mutation is rollback-bound).
// ---------------------------------------------------------------------------

export function createMysqlAuthorizationPort(db: Knex): AuthorizationPort & {
  critical: { runGuarded: <T>(work: (tx: GuardedTransactionScope) => Promise<T>) => Promise<T> };
} {
  const buildMutations = (conn: Knex | Knex.Transaction): AuthorizationMutationPort => {
    const requireRole = async (roleId: string): Promise<{ is_system: boolean | number }> => {
      const rows = await conn(ROLES).where('role_id', roleId).limit(1).select('is_system');
      if (rows.length === 0) throw new AuthorizationError('unknown-role');
      return rows[0];
    };
    const requireGroup = async (groupId: string): Promise<void> => {
      const rows = await conn(GROUPS).where('group_id', groupId).limit(1);
      if (rows.length === 0) throw new AuthorizationError('unknown-group');
    };
    const roleInUse = async (roleId: string): Promise<boolean> => {
      const ur = await conn('user_roles').where('role_id', roleId).limit(1);
      if (ur.length > 0) return true;
      const gr = await conn('group_roles').where('role_id', roleId).limit(1);
      return gr.length > 0;
    };
    const getRole = async (roleId: string): Promise<Role | null> => {
      const rows = await conn(ROLES).where('role_id', roleId).limit(1).select('role_id', 'name', 'is_system', 'status', 'created_at', 'updated_at');
      const row = rows[0];
      if (!row) return null;
      return {
        roleId: row.role_id,
        name: row.name,
        isSystem: systemOf(row.is_system),
        status: row.status as AuthorizationStatus,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
      };
    };
    const getGroup = async (groupId: string): Promise<Group | null> => {
      const rows = await conn.raw(`SELECT group_id, name, status, created_at, updated_at FROM ${GROUPS_RAW} WHERE group_id = ?`, [groupId]);
      const row = rows[0][0];
      if (!row) return null;
      return {
        groupId: row.group_id,
        name: row.name,
        status: row.status as AuthorizationStatus,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
      };
    };

    return {
      // ----- roles -----
      async createRole(name: string, permissionIds: string[], now: number) {
        const idTaken = async (candidate: string): Promise<boolean> =>
          (await conn(ROLES).where('role_id', candidate).limit(1)).length > 0;
        const roleId = await newRoleIdAsync(idTaken);
        try {
          await conn(ROLES).insert({
            role_id: roleId,
            name,
            is_system: 0,
            status: 'active',
            created_at: dateOf(now),
            updated_at: dateOf(now),
          });
        } catch (error) {
          if (classifySqlError(error) !== 'unique-conflict') throw error; // loud storage failure
          // roles_name_uk collision (unique index); the pre-check inside the anchor
          // makes this rare — the error code stays the stable port vocabulary.
          throw new AuthorizationError('role-name-taken');
        }
        if (permissionIds.length > 0) {
          await conn('role_permissions').insert(permissionIds.map((permissionId) => ({ role_id: roleId, permission_id: permissionId })));
        }
        return { roleId, name, isSystem: false, status: 'active', createdAt: isoOf(now), updatedAt: isoOf(now) };
      },
      getRole,
      async getRoleByName(name: string) {
        const rows = await conn(ROLES).where('name', name).limit(1).select('role_id');
        return rows[0] ? getRole(rows[0].role_id) : null;
      },
      async listRoles() {
        const rows = await conn(ROLES).select('role_id', 'name', 'is_system', 'status', 'created_at', 'updated_at');
        return rows.map(
          (row: { role_id: string; name: string; is_system: boolean | number; status: string; created_at: Date; updated_at: Date }) => ({
            roleId: row.role_id,
            name: row.name,
            isSystem: systemOf(row.is_system),
            status: row.status as AuthorizationStatus,
            createdAt: new Date(row.created_at).toISOString(),
            updatedAt: new Date(row.updated_at).toISOString(),
          })
        );
      },
      async setRoleStatus(roleId: string, to: AuthorizationStatus, now: number) {
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        await conn(ROLES).where('role_id', roleId).update({ status: to, updated_at: dateOf(now) });
        return getRole(roleId);
      },
      async deleteRole(roleId: string) {
        await requireRole(roleId);
        if (await roleInUse(roleId)) throw new AuthorizationError('role-in-use');
        await conn('role_permissions').where('role_id', roleId).delete();
        await conn(ROLES).where('role_id', roleId).delete();
      },
      async grantRolePermission(roleId: string, permissionId: string, now: number) {
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        const existing = await conn('role_permissions').where({ role_id: roleId, permission_id: permissionId }).limit(1);
        if (existing.length > 0) return; // idempotent
        await conn('role_permissions').insert({ role_id: roleId, permission_id: permissionId });
        await conn(ROLES).where('role_id', roleId).update({ updated_at: dateOf(now) });
      },
      async revokeRolePermission(roleId: string, permissionId: string) {
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        await conn('role_permissions').where({ role_id: roleId, permission_id: permissionId }).delete();
      },
      async permissionsOfRole(roleId: string) {
        await requireRole(roleId);
        const rows = await conn('role_permissions').where('role_id', roleId).select('permission_id');
        return rows.map((row: { permission_id: string }) => row.permission_id);
      },
      async isRoleInUse(roleId: string) {
        await requireRole(roleId);
        return roleInUse(roleId);
      },
      // ----- groups -----
      async createGroup(name: string, now: number) {
        const idTaken = async (candidate: string): Promise<boolean> =>
          (await conn(GROUPS).where('group_id', candidate).limit(1)).length > 0;
        const groupId = await newGroupIdAsync(idTaken);
        try {
          await conn.raw(`INSERT INTO ${GROUPS_RAW} (group_id, name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`, [
            groupId,
            name,
            dateOf(now),
            dateOf(now),
          ]);
        } catch (error) {
          if (classifySqlError(error) !== 'unique-conflict') throw error; // loud storage failure
          // groups_name_uk collision (unique index).
          throw new AuthorizationError('group-name-taken');
        }
        return { groupId, name, status: 'active', createdAt: isoOf(now), updatedAt: isoOf(now) };
      },
      getGroup,
      async getGroupByName(name: string) {
        const rows = await conn.raw(`SELECT group_id FROM ${GROUPS_RAW} WHERE name = ? LIMIT 1`, [name]);
        return rows[0][0] ? getGroup(rows[0][0].group_id) : null;
      },
      async listGroups() {
        const rows = await conn.raw(`SELECT group_id, name, status, created_at, updated_at FROM ${GROUPS_RAW}`);
        return rows[0].map(
          (row: { group_id: string; name: string; status: string; created_at: Date; updated_at: Date }) => ({
            groupId: row.group_id,
            name: row.name,
            status: row.status as AuthorizationStatus,
            createdAt: new Date(row.created_at).toISOString(),
            updatedAt: new Date(row.updated_at).toISOString(),
          })
        );
      },
      async setGroupStatus(groupId: string, to: AuthorizationStatus, now: number) {
        await requireGroup(groupId);
        await conn.raw(`UPDATE ${GROUPS_RAW} SET status = ?, updated_at = ? WHERE group_id = ?`, [to, dateOf(now), groupId]);
        return getGroup(groupId);
      },
      async deleteGroup(groupId: string) {
        await requireGroup(groupId);
        const members = await conn('user_groups').where('group_id', groupId).limit(1);
        if (members.length > 0) throw new AuthorizationError('group-in-use');
        await conn('group_roles').where('group_id', groupId).delete();
        await conn.raw(`DELETE FROM ${GROUPS_RAW} WHERE group_id = ?`, [groupId]);
      },
      async addRoleToGroup(groupId: string, roleId: string, now: number) {
        await requireGroup(groupId);
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        const existing = await conn('group_roles').where({ group_id: groupId, role_id: roleId }).limit(1);
        if (existing.length > 0) return; // idempotent
        await conn('group_roles').insert({ group_id: groupId, role_id: roleId, created_at: dateOf(now) });
      },
      async removeRoleFromGroup(groupId: string, roleId: string) {
        await requireGroup(groupId);
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        await conn('group_roles').where({ group_id: groupId, role_id: roleId }).delete();
      },
      async rolesOfGroup(groupId: string) {
        await requireGroup(groupId);
        const rows = await conn('group_roles as gr')
          .join(`${ROLES} as r`, 'r.role_id', 'gr.role_id')
          .where('gr.group_id', groupId)
          .select('r.role_id', 'r.status');
        return rows.map((row: { role_id: string; status: string }) => ({
          roleId: row.role_id,
          roleStatus: row.status as AuthorizationStatus,
        }));
      },
      async isGroupInUse(groupId: string) {
        await requireGroup(groupId);
        const members = await conn('user_groups').where('group_id', groupId).limit(1);
        return members.length > 0;
      },
      // ----- user assignments -----
      async grantUserRole(userId: string, roleId: string, now: number) {
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        const existing = await conn('user_roles').where({ user_id: userId, role_id: roleId }).limit(1);
        if (existing.length > 0) return; // idempotent
        await conn('user_roles').insert({ user_id: userId, role_id: roleId, created_at: dateOf(now) });
      },
      async revokeUserRole(userId: string, roleId: string) {
        const role = await requireRole(roleId);
        if (systemOf(role.is_system)) throw new AuthorizationError('system-role');
        await conn('user_roles').where({ user_id: userId, role_id: roleId }).delete();
      },
      async joinUserGroup(userId: string, groupId: string, now: number) {
        await requireGroup(groupId);
        const existing = await conn('user_groups').where({ user_id: userId, group_id: groupId }).limit(1);
        if (existing.length > 0) return; // idempotent
        await conn('user_groups').insert({ user_id: userId, group_id: groupId, created_at: dateOf(now) });
      },
      async leaveUserGroup(userId: string, groupId: string) {
        await requireGroup(groupId);
        await conn('user_groups').where({ user_id: userId, group_id: groupId }).delete();
      },
      async hasUserRole(userId: string, roleId: string) {
        const rows = await conn('user_roles').where({ user_id: userId, role_id: roleId }).limit(1);
        return rows.length > 0;
      },
      async isUserInGroup(userId: string, groupId: string) {
        const rows = await conn('user_groups').where({ user_id: userId, group_id: groupId }).limit(1);
        return rows.length > 0;
      },
    };
  };

  return {
    async loadUserAuthorization(userId: string) {
      return loadView(db, userId);
    },
    async effectivePermissionsFor(userId: string) {
      const view = await loadView(db, userId);
      if (!view) return [];
      return computeEffective(view);
    },
    async can(userId: string, permissionId: string) {
      const view = await loadView(db, userId);
      if (!view) return false;
      return decideCan(view, permissionId);
    },
    critical: {
      async runGuarded<T>(work: (tx: GuardedTransactionScope) => Promise<T>) {
        return withContentionBudget(() =>
          db.transaction(async (trx) => {
            await acquireAuthorizationGuard(trx); // ALWAYS the first statement
            const tx: GuardedTransactionScope = {
              loadUserAuthorization: (userId: string) => loadView(trx, userId),
              countActiveAdminHolders: () => countActiveAdminHolders(trx),
              mutations: buildMutations(trx), // rollback-bound, anchor-bound
            };
            return work(tx);
          }, { isolationLevel: 'read committed' })
        );
      },
    },
    ...buildMutations(db),
  };
}
// ---------------------------------------------------------------------------
// The privileged system-role store (MySQL)
// ---------------------------------------------------------------------------

export function createMysqlSystemRoleStore(db: Knex): SystemRoleStore {
  return {
    async findSystemRole(within?: unknown) {
      return findSystemRoleRow((within as Knex) ?? db);
    },
    async createSystemRole(name: string, now: number, within?: unknown) {
      return insertSystemRoleRow((within as Knex) ?? db, name, now);
    },
    async attachSystemRoleToUser(userId: string, roleId: string, now: number, within?: unknown) {
      return attachSystemRoleRow((within as Knex) ?? db, userId, roleId, now);
    },
  };
}
