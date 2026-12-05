/**
 * MySQL adapter of the User repository (GO U1). The ONLY place where the User profile
 * meets SQL; the port and the routes never see a driver, a table name or an engine error.
 *
 * Conventions honored (socle, evolution docs):
 * - DATETIME(3) UTC timestamps set server-side (SOC-10): `created_at` written once,
 *   `updated_at` regenerated on every real change; instants travel as ISO strings;
 * - uniqueness (username, e-mail) is the NATIVE constraint — a duplicate key is translated
 *   BY CONSTRAINT NAME (`users_username_uk` → username-taken, `users_email_uk` →
 *   email-taken), races included: two concurrent creations of the same username, exactly
 *   one succeeds;
 * - the profile update is state-final (PUT) inside one transaction with a row lock
 *   (SELECT … FOR UPDATE), the display name re-derived from the stored names;
 * - lookups normalize their input (trim + lowercase); writes validate the core shapes
 *   strictly and never "fix" a value (the CHECKs of migration 003_user are defense in
 *   depth, verified by the gated suite through a raw connection);
 * - the PK `user_id` and the FK `stock_entries_user_fk` are untouched (never a
 *   replacement, only the socle enrichment).
 */

import type { Knex } from 'knex';
import type { User, UserCreation, UserProfilePatch } from '@/core/user';
import {
  checkUserStatusTransition,
  deriveDisplayName,
  isUserStatus,
  isValidName,
  isValidUserEmail,
  isValidUsername,
  normalizeEmail,
  normalizeUsername,
  normalizePreferredLanguage,
  normalizeUserPhone,
} from '@/core/user';
import { newUserId } from '../../user/userId';
import { classifySqlError, withContentionBudget } from './errors';
import { runInTransaction, type TransactionScope } from './transactions';
import { UserRepositoryError, type UserRepository } from '../../user/userRepository';

const TABLE = 'users';

/** Translates one unique-key violation to the port's stable code, keyed on the constraint
 *  name present in the driver error (knex rewrites `message` to the SQL statement — the
 *  driver text lives in `sqlMessage`; the name token is read from there, never guessed). */
function uniqueCodeFrom(error: unknown): UserRepositoryError['code'] | null {
  const driver = error as { sqlMessage?: unknown; message?: unknown; errno?: unknown } | null | undefined;
  const isDuplicate = classifySqlError(error) === 'unique-conflict';
  if (!isDuplicate) return null;
  const message = String(driver?.sqlMessage ?? driver?.message ?? '');
  // mysql2 spells a duplicate key "… for key 'users.users_username_uk'" (qualified) — the
  // table prefix is stripped before the constraint-name lookup.
  const match = /CONSTRAINT `([^`]+)`/.exec(message) ?? /for key '([^']+)'/.exec(message);
  const name = match?.[1]?.includes('.') ? (match[1].split('.').pop() as string) : match?.[1];
  switch (name) {
    case 'users_username_uk':
      return 'username-taken';
    case 'users_email_uk':
      return 'email-taken';
    default:
      return 'invalid-input';
  }
}

/** The users INSERT, shared by the repository and the registration composition (the
 *  Authentication domain composes it with the credentials insert in ONE transaction). */
export async function insertUserRow(
  trx: Knex,
  value: {
    username: string;
    email: string;
    firstName: string;
    lastName: string;
    preferredLanguage: string;
    phone?: string | null;
    status: string;
  },
  userId: string
): Promise<void> {
  const now = new Date();
  await trx(TABLE).insert({
    user_id: userId,
    username: value.username,
    email: value.email,
    first_name: value.firstName,
    last_name: value.lastName,
    display_name: deriveDisplayName(value.firstName, value.lastName),
    phone: value.phone ?? null,
    preferred_language: value.preferredLanguage,
    status: value.status,
    deletion_requested_at: null,
    created_at: now,
    updated_at: now,
  });
}

function asRepositoryError(error: unknown): UserRepositoryError {
  if (error instanceof UserRepositoryError) return error;
  const unique = uniqueCodeFrom(error);
  if (unique) return new UserRepositoryError(unique);
  const classification = classifySqlError(error);
  if (classification === 'storage-unavailable') {
    return new UserRepositoryError('storage-unavailable');
  }
  return new UserRepositoryError('storage-unavailable', error instanceof Error ? error.message : undefined);
}

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : value);

interface UserRow {
  user_id: string;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  display_name: string;
  phone: string | null;
  preferred_language: string;
  status: string;
  deletion_requested_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const rowToUser = (row: UserRow): User => ({
  userId: row.user_id,
  username: row.username,
  email: row.email,
  firstName: row.first_name,
  lastName: row.last_name,
  displayName: row.display_name,
  ...(row.phone ? { phone: row.phone } : {}),
  preferredLanguage: row.preferred_language,
  status: isUserStatus(row.status) ? row.status : 'pending_verification',
  ...(row.deletion_requested_at ? { deletionRequestedAt: iso(row.deletion_requested_at) } : {}),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

/** Strict shape validation of a creation input (a memory adapter runs the same checks). */
export function validatedCreation(input: UserCreation) {
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);
  const firstName = (input.firstName ?? '').trim();
  const lastName = (input.lastName ?? '').trim();
  const language = normalizePreferredLanguage(input.preferredLanguage);
  const phone = normalizeUserPhone(input.phone);
  const problems: string[] = [];
  if (!isValidUsername(username)) problems.push('username');
  if (!isValidUserEmail(email)) problems.push('email');
  if (!isValidName(firstName)) problems.push('firstName');
  if (!isValidName(lastName)) problems.push('lastName');
  if (language === null) problems.push('preferredLanguage');
  if (problems.length) throw new UserRepositoryError('invalid-input', problems.join(','));
  const status = input.status ?? 'pending_verification';
  if (!isUserStatus(status)) throw new UserRepositoryError('invalid-input', `status ${String(status)}`);
  return { username, email, firstName, lastName, preferredLanguage: language as string, phone, status };
}

export function createMysqlUserRepository(db: Knex): UserRepository {
  const scope: TransactionScope = runInTransaction(db);

  const insertUser = async (trx: Knex, value: ReturnType<typeof validatedCreation>, userId: string): Promise<void> =>
    insertUserRow(trx, value, userId);

  return {
    async get(userId) {
      if (typeof userId !== 'string' || userId.length === 0 || userId.length > 64) return null;
      const row = await db(TABLE).where({ user_id: userId }).first('*');
      return row ? rowToUser(row as UserRow) : null;
    },

    async findByUsername(username) {
      const row = await db(TABLE)
        .where({ username: normalizeUsername(username) })
        .first('*');
      return row ? rowToUser(row as UserRow) : null;
    },

    async findByEmail(email) {
      const row = await db(TABLE)
        .where({ email: normalizeEmail(email) })
        .first('*');
      return row ? rowToUser(row as UserRow) : null;
    },

    async create(input) {
      const value = validatedCreation(input);
      // The id is generated app-side with the project's existing format (or supplied by
      // the caller — bootstrap/tests): the PK rejects any concurrent claimant.
      const userId = input.userId && input.userId.length > 0 ? input.userId : newUserId();
      try {
        await withContentionBudget(() => scope(async (trx) => insertUser(trx, value, userId)));
      } catch (error) {
        throw asRepositoryError(error);
      }
      const created = await db(TABLE).where({ user_id: userId }).first('*');
      return rowToUser(created as UserRow);
    },

    async updateProfile(userId, patch: UserProfilePatch) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          const row = await trx(TABLE).where({ user_id: userId }).forUpdate().first('*');
          if (!row) return null;
          const current = rowToUser(row as UserRow);
          const firstName = patch.firstName !== undefined ? String(patch.firstName).trim() : current.firstName;
          const lastName = patch.lastName !== undefined ? String(patch.lastName).trim() : current.lastName;
          if (!isValidName(firstName) || !isValidName(lastName)) {
            throw new UserRepositoryError('invalid-input', 'name');
          }
          let phone: string | null = row.phone;
          if (patch.phone !== undefined) {
            const normalized = normalizeUserPhone(patch.phone ?? '');
            if (patch.phone !== null && patch.phone !== '' && normalized === undefined) {
              throw new UserRepositoryError('invalid-input', 'phone');
            }
            phone = normalized ?? null;
          }
          let language = row.preferred_language;
          if (patch.preferredLanguage !== undefined) {
            const normalized = normalizePreferredLanguage(patch.preferredLanguage);
            if (normalized === null) throw new UserRepositoryError('invalid-input', 'preferredLanguage');
            language = normalized;
          }
          await trx(TABLE)
            .where({ user_id: userId })
            .update({
              first_name: firstName,
              last_name: lastName,
              display_name: deriveDisplayName(firstName, lastName),
              phone,
              preferred_language: language,
              updated_at: new Date(),
            });
          const updated = await trx(TABLE).where({ user_id: userId }).first('*');
          return rowToUser(updated as UserRow);
        })
      ).catch((error: unknown) => {
        throw asRepositoryError(error);
      });
    },

    async setStatus(userId, to, now) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          const row = await trx(TABLE).where({ user_id: userId }).forUpdate().first('*');
          if (!row) return null;
          const current = rowToUser(row as UserRow);
          // The core state machine decides — the storage never invents a transition.
          if (checkUserStatusTransition(current.status, to) !== null) {
            throw new UserRepositoryError('invalid-input', `transition ${current.status} -> ${to}`);
          }
          await trx(TABLE)
            .where({ user_id: userId })
            .update({ status: to, updated_at: new Date(now) });
          const updated = await trx(TABLE).where({ user_id: userId }).first('*');
          return rowToUser(updated as UserRow);
        })
      ).catch((error: unknown) => {
        throw asRepositoryError(error);
      });
    },

    async setUsername(userId, username, now) {
      const normalized = normalizeUsername(username);
      if (!isValidUsername(normalized)) throw new UserRepositoryError('invalid-input', 'username');
      try {
        return await withContentionBudget(() =>
          scope(async (trx) => {
            const updated = await trx(TABLE)
              .where({ user_id: userId })
              .update({ username: normalized, updated_at: new Date(now) });
            if (updated === 0) return null;
            const row = await trx(TABLE).where({ user_id: userId }).first('*');
            return rowToUser(row as UserRow);
          })
        );
      } catch (error) {
        throw asRepositoryError(error);
      }
    },

    async setEmail(userId, email, now) {
      const normalized = normalizeEmail(email);
      if (!isValidUserEmail(normalized)) throw new UserRepositoryError('invalid-input', 'email');
      try {
        return await withContentionBudget(() =>
          scope(async (trx) => {
            // The UNIQUE constraint revalidates the uniqueness AT CONFIRMATION TIME
            // (transactional guarantee of the change-email flow).
            const updated = await trx(TABLE)
              .where({ user_id: userId })
              .update({ email: normalized, updated_at: new Date(now) });
            if (updated === 0) return null;
            const row = await trx(TABLE).where({ user_id: userId }).first('*');
            return rowToUser(row as UserRow);
          })
        );
      } catch (error) {
        throw asRepositoryError(error);
      }
    },

    async pageUsers({ search, after, limit }) {
      // The search term is LOWER()-aligned for PostgreSQL (whose LIKE is case-sensitive)
      // and the LIKE wildcards in the term are ESCAPED (audit F-1/F-2): `%`, `_` and the
      // escape character itself match literally — the same literal-substring semantics
      // as the memory reference, case-insensitive on both. NEVER `.whereLike` (it
      // appends `COLLATE utf8_bin` — incompatible with utf8mb4).
      const escapeLike = (term: string): string =>
        term.replace(/!/g, '!!').replace(/%/g, '!%').replace(/_/g, '!_');
      const raw = search.trim().toLowerCase();
      const needle = `%${escapeLike(raw)}%`;
      const likeFilter = (q: { whereRaw: (sql: string, bindings: unknown[]) => void }): void => {
        if (!raw) return;
        q.whereRaw(
          "(LOWER(email) LIKE ? ESCAPE '!' OR LOWER(username) LIKE ? ESCAPE '!' OR LOWER(display_name) LIKE ? ESCAPE '!')",
          [needle, needle, needle]
        );
      };
      const base = db(TABLE).whereNot('status', 'deleted');
      if (raw) base.andWhere(likeFilter);
      if (after) base.andWhere('username', '>', after);
      const rows = await base.clone().orderBy('username', 'asc').limit(limit).select('*');
      const countRow = await db(TABLE).whereNot('status', 'deleted').where(likeFilter).count('* as n').first();
      const total = Number((countRow as { n: number | string } | undefined)?.n ?? 0);
      const items = rows.map((row) => rowToUser(row as UserRow));
      // A full page MAY have a next one: the cursor is the last username; the next page
      // answers empty when the directory is exhausted (the standard keyset pattern).
      const nextCursor = items.length > 0 && items.length === limit ? items[items.length - 1].username : null;
      return { items, total, nextCursor };
    },
  };
}
