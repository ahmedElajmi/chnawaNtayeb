/**
// touch
 * MySQL adapter of the Authentication ports (GO U2). The ONLY place where the credentials
 * and the sessions meet SQL (validated cadrage — the SQL never leaks into the port).
 *
 * Guarantees implemented here (transactionally, on real storage):
 * - the lockout accounting is ATOMIC: SELECT … FOR UPDATE on the credentials row, compute
 *  against the given settings, one update — N concurrent failures count exactly N;
 * - the registration composes the user row AND its credentials in ONE transaction (the
 *  account is never created without its credentials);
 * - the success path resets the counter, clears the lock and stamps `users.last_login` in
 *  one transaction;
 * - tokens are consumed atomically (one conditional UPDATE — usage unique);
 * - pending tokens are replaced atomically (the new demand revokes the previous ones in
 *  the same transaction);
 * - every unique/lock violation is translated BY CONSTRAINT NAME to the port's stable
 *  codes; the connection errors become `storage-unavailable`.
 */

import type { Knex } from 'knex';
import type {
  AuthenticationRecord,
  EmailTokenRecord,
  PasswordTokenRecord,
  SecuritySettings,
  SessionRecord,
} from '@/core/authentication';
import { DEFAULT_SECURITY_SETTINGS, computeSessionWindow, refreshedExpiry } from '@/core/authentication';
import type { User } from '@/core/user';
import { isUserStatus } from '@/core/user';
import { runInTransaction, type TransactionScope } from './transactions';
import { classifySqlError, withContentionBudget } from './errors';
import { insertUserRow, validatedCreation } from './userRepository';
import {
  acquireAuthorizationGuard,
  attachSystemRoleRow,
  countActiveAdminHolders,
  findSystemRoleRow,
  insertSystemRoleRow,
} from './authorizationRepository';
import { AuthorizationError } from '../../authorization/ports';
import { newUserId } from '../../user/userId';
import { UserRepositoryError } from '../../user/userRepository';
import {
  AuthenticationError,
  type AuthenticationRepository,
  type RegistrationStore,
  type SecuritySettingsRepository,
  type SecurityTokenRepository,
  type SessionRepository,
} from '../../authentication/ports';

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : value);

interface AuthRow {
  user_id: string;
  password_phc: string;
  failed_attempts: number;
  locked_until: Date | null;
  updated_at: Date;
}

const rowToAuth = (row: AuthRow): AuthenticationRecord => ({
  userId: row.user_id,
  passwordPhc: row.password_phc,
  failedAttempts: Number(row.failed_attempts),
  ...(row.locked_until ? { lockedUntil: iso(row.locked_until) } : {}),
  updatedAt: iso(row.updated_at),
});

interface SessionRow {
  token_hash: string;
  user_id: string;
  remember_me: number;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
}

const rowToSession = (row: SessionRow): SessionRecord => ({
  tokenHash: row.token_hash,
  userId: row.user_id,
  rememberMe: Number(row.remember_me) === 1,
  createdAt: iso(row.created_at),
  lastSeenAt: iso(row.last_seen_at),
  expiresAt: iso(row.expires_at),
  absoluteExpiresAt: iso(row.absolute_expires_at),
  ...(row.revoked_at ? { revokedAt: iso(row.revoked_at) } : {}),
});

interface EmailTokenRow {
  token_hash: string;
  user_id: string;
  purpose: string;
  new_email: string | null;
  expires_at: Date;
  used_at: Date | null;
  revoked_at: Date | null;
}

const rowToEmailToken = (row: EmailTokenRow): EmailTokenRecord => ({
  tokenHash: row.token_hash,
  userId: row.user_id,
  purpose: row.purpose === 'change' ? 'change' : 'verify',
  ...(row.new_email ? { newEmail: row.new_email } : {}),
  expiresAt: iso(row.expires_at),
  ...(row.used_at ? { usedAt: iso(row.used_at) } : {}),
  ...(row.revoked_at ? { revokedAt: iso(row.revoked_at) } : {}),
});

interface PasswordTokenRow {
  token_hash: string;
  user_id: string;
  expires_at: Date;
  used_at: Date | null;
  revoked_at: Date | null;
}

const rowToPasswordToken = (row: PasswordTokenRow): PasswordTokenRecord => ({
  tokenHash: row.token_hash,
  userId: row.user_id,
  expiresAt: iso(row.expires_at),
  ...(row.used_at ? { usedAt: iso(row.used_at) } : {}),
  ...(row.revoked_at ? { revokedAt: iso(row.revoked_at) } : {}),
});

/** Translates the registration composition's unique violations to the stable codes. */
function registrationErrorCode(error: unknown): UserRepositoryError['code'] | null {
  const isDuplicate = classifySqlError(error) === 'unique-conflict';
  if (!isDuplicate) return null;
  const message = String(
    (error as { sqlMessage?: string; message?: string }).sqlMessage ?? (error as { message?: string }).message ?? ''
  );
  const match = /CONSTRAINT `([^`]+)`/.exec(message) ?? /for key '([^']+)'/.exec(message);
  const name = match?.[1]?.includes('.') ? (match[1].split('.').pop() as string) : match?.[1];
  if (name === 'users_username_uk') return 'username-taken';
  if (name === 'users_email_uk') return 'email-taken';
  return 'invalid-input';
}

function asAuthenticationError(error: unknown): Error {
  // The Authorization errors of the privileged composition pass through unchanged
  // (`super-admin-exists` etc. — stable Authorization port vocabulary).
  if (error instanceof AuthorizationError) return error;
  if (error instanceof AuthenticationError) return error as AuthenticationError;
  if (error instanceof UserRepositoryError) {
    if (error.code === 'username-taken') return new AuthenticationError('username-taken');
    if (error.code === 'email-taken') return new AuthenticationError('email-taken');
    return new AuthenticationError('invalid-input', error.reason);
  }
  const registration = registrationErrorCode(error);
  if (registration === 'username-taken') return new AuthenticationError('username-taken');
  if (registration === 'email-taken') return new AuthenticationError('email-taken');
  const classification = classifySqlError(error);
  if (classification === 'storage-unavailable') return new AuthenticationError('storage-unavailable');
  return new AuthenticationError('storage-unavailable', error instanceof Error ? error.message : undefined);
}

export function createMysqlAuthenticationRepository(db: Knex): AuthenticationRepository {
  const scope: TransactionScope = runInTransaction(db);

  return {
    async get(userId) {
      if (typeof userId !== 'string' || userId.length === 0 || userId.length > 64) return null;
      const row = await db('authentication').where({ user_id: userId }).first('*');
      return row ? rowToAuth(row as AuthRow) : null;
    },

    async create(userId, passwordPhc, now) {
      try {
        await db('authentication').insert({
          user_id: userId,
          password_phc: passwordPhc,
          failed_attempts: 0,
          locked_until: null,
          updated_at: new Date(now),
        });
      } catch (error) {
        throw asAuthenticationError(error);
      }
    },

    async recordFailure(userId, settings, now) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          // The atomic lockout: the row is locked for the whole read-modify-write.
          const row = await trx('authentication').where({ user_id: userId }).forUpdate().first('*');
          if (!row) throw new AuthenticationError('unknown-user');
          const auth = rowToAuth(row as AuthRow);
          const attempts = auth.failedAttempts + 1;
          const locked = attempts >= settings.lockoutMaxAttempts;
          let updated: AuthenticationRecord;
          if (locked && settings.lockoutAutoUnlock) {
            // Auto-unlock: the time-lock engages and the counter restarts.
            updated = {
              ...auth,
              failedAttempts: 0,
              lockedUntil: new Date(now + settings.lockoutMinutes * 60_000).toISOString(),
              updatedAt: new Date(now).toISOString(),
            };
            await trx('authentication')
              .where({ user_id: userId })
              .update({
                failed_attempts: 0,
                locked_until: new Date(now + settings.lockoutMinutes * 60_000),
                updated_at: new Date(now),
              });
          } else if (locked) {
            // No auto-unlock: the account stays at the threshold until an administrative
            // unlock (the counter is NOT reset — it is the refusal criterion).
            updated = { ...auth, failedAttempts: attempts, updatedAt: new Date(now).toISOString() };
            await trx('authentication')
              .where({ user_id: userId })
              .update({ failed_attempts: attempts, updated_at: new Date(now) });
          } else {
            // Sub-threshold failure: the counter moves, an engaged lock is untouched.
            updated = { ...auth, failedAttempts: attempts, updatedAt: new Date(now).toISOString() };
            await trx('authentication')
              .where({ user_id: userId })
              .update({ failed_attempts: attempts, updated_at: new Date(now) });
          }
          return updated;
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async recordSuccess(userId, now) {
      await withContentionBudget(() =>
        scope(async (trx) => {
          await trx('authentication')
            .where({ user_id: userId })
            .update({ failed_attempts: 0, locked_until: null, updated_at: new Date(now) });
          await trx('users')
            .where({ user_id: userId })
            .update({ last_login: new Date(now) });
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async updatePassword(userId, passwordPhc, now) {
      try {
        const updated = await db('authentication')
          .where({ user_id: userId })
          .update({ password_phc: passwordPhc, failed_attempts: 0, locked_until: null, updated_at: new Date(now) });
        if (updated === 0) throw new AuthenticationError('unknown-user');
      } catch (error) {
        throw asAuthenticationError(error);
      }
    },

    async unlockCredentials(userId, now) {
      try {
        await db('authentication')
          .where({ user_id: userId })
          .update({ failed_attempts: 0, locked_until: null, updated_at: new Date(now) });
      } catch (error) {
        throw asAuthenticationError(error);
      }
    },
  };
}

/** The registration composition: the user row AND its credentials in ONE transaction. */
/** The privileged composition step (U3): finds-or-creates the system role BY PROPERTY
 *  and attaches it to the fresh account, inside the CALLER'S transaction. Extracted as
 *  a standalone function (no closures): the compiler keeps the narrowing exact; a
 *  `undefined` opt-in is a plain no-op (the ordinary registration path). */
async function composeSystemRoleForBootstrap(
  trx: Knex,
  userId: string,
  superAdmin: { systemRoleName: string } | undefined,
  now: number
): Promise<void> {
  if (superAdmin === undefined) return;
  let role = await findSystemRoleRow(trx);
  if (role === null) {
    try {
      role = await insertSystemRoleRow(trx, superAdmin.systemRoleName, now);
    } catch (insertError) {
      if (!(insertError instanceof AuthorizationError) || insertError.code !== 'role-name-taken') throw insertError;
      role = await findSystemRoleRow(trx); // concurrent creation: re-read by property
    }
  }
  if (role === null) throw new AuthorizationError('storage-unavailable', 'system role missing after collision');
  await attachSystemRoleRow(trx, userId, role.roleId, now);
}

export function createMysqlRegistration(db: Knex): RegistrationStore {
  const scope: TransactionScope = runInTransaction(db);

  return {
    async registerAccount(input) {
      try {
        return await withContentionBudget(() =>
          scope(async (trx) => {
            // The U3 super-admin opt-in: the authorization anchor is ALWAYS the first
            // statement; the super-admin-exists refusal happens BEFORE any insert (the
            // whole composition rolls back — the account is NOT created).
            if (input.superAdmin) {
              await acquireAuthorizationGuard(trx);
              const holders = await countActiveAdminHolders(trx);
              if (holders > 0) throw new AuthorizationError('super-admin-exists');
            }
            const value = validatedCreation({
              username: input.user.username,
              email: input.user.email,
              firstName: input.user.firstName,
              lastName: input.user.lastName,
              ...(input.user.phone ? { phone: input.user.phone } : {}),
              preferredLanguage: input.user.preferredLanguage,
              status: input.user.status,
            });
            // Exactly one claimant wins the PK / the UNIQUE constraints — the native
            // protection against concurrent and repeated runs (bootstrap included).
            const userId = input.user.userId && input.user.userId.length > 0 ? input.user.userId : newUserId(input.now);
            await insertUserRow(trx, value, userId);
            await trx('authentication').insert({
              user_id: userId,
              password_phc: input.passwordPhc,
              failed_attempts: 0,
              locked_until: null,
              updated_at: new Date(input.now),
            });
            const row = await trx('users').where({ user_id: userId }).first('*');
            const r = row as {
              user_id: string;
              username: string;
              email: string;
              first_name: string;
              last_name: string;
              display_name: string;
              phone: string | null;
              preferred_language: string;
              status: string;
              created_at: Date;
              updated_at: Date;
            };
            const created: User = {
              userId: r.user_id,
              username: r.username,
              email: r.email,
              firstName: r.first_name,
              lastName: r.last_name,
              displayName: r.display_name,
              ...(r.phone ? { phone: r.phone } : {}),
              preferredLanguage: r.preferred_language,
              status: isUserStatus(r.status) ? r.status : 'pending_verification',
              createdAt: iso(r.created_at),
              updatedAt: iso(r.updated_at),
            } as User;
            // The privileged composition AFTER the account rows, inside the SAME
            // transaction (the anchor above already serialized the whole section).
            await composeSystemRoleForBootstrap(trx, userId, input.superAdmin, input.now);
            return created;
          })
        );
      } catch (error) {
        throw asAuthenticationError(error);
      }
    },
  };
}

export function createMysqlSessionRepository(db: Knex): SessionRepository {
  const scope: TransactionScope = runInTransaction(db);

  return {
    async create(input) {
      const window = computeSessionWindow(input.now, input.rememberMe, input.settings);
      const nowDate = new Date(input.now);
      const record: SessionRecord = {
        tokenHash: input.tokenHash,
        userId: input.userId,
        rememberMe: input.rememberMe,
        createdAt: nowDate.toISOString(),
        lastSeenAt: nowDate.toISOString(),
        expiresAt: window.expiresAt,
        absoluteExpiresAt: window.absoluteExpiresAt,
      };
      await db('sessions').insert({
        token_hash: input.tokenHash,
        user_id: input.userId,
        remember_me: input.rememberMe ? 1 : 0,
        created_at: nowDate,
        last_seen_at: nowDate,
        expires_at: new Date(window.expiresAt),
        absolute_expires_at: new Date(window.absoluteExpiresAt),
        revoked_at: null,
      });
      return record;
    },

    async findByHash(tokenHash) {
      if (typeof tokenHash !== 'string' || tokenHash.length === 0 || tokenHash.length > 128) return null;
      const row = await db('sessions').where({ token_hash: tokenHash }).first('*');
      return row ? rowToSession(row as SessionRow) : null;
    },

    async touch(tokenHash, now, settings) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          const row = await trx('sessions').where({ token_hash: tokenHash }).forUpdate().first('*');
          if (!row) return null;
          const session = rowToSession(row as SessionRow);
          // Amortized renewal: the idle window moves only when the last stamp is old.
          if (now - Date.parse(session.lastSeenAt) < 60_000) return session;
          const expiresAt = refreshedExpiry(now, session, settings);
          await trx('sessions')
            .where({ token_hash: tokenHash })
            .update({ last_seen_at: new Date(now), expires_at: new Date(expiresAt) });
          return { ...session, lastSeenAt: new Date(now).toISOString(), expiresAt };
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async revoke(tokenHash, now) {
      try {
        const updated = await db('sessions')
          .where({ token_hash: tokenHash })
          .whereNull('revoked_at')
          .where('expires_at', '>', new Date(now))
          .where('absolute_expires_at', '>', new Date(now))
          .update({ revoked_at: new Date(now) });
        return updated > 0;
      } catch (error) {
        throw asAuthenticationError(error);
      }
    },

    async revokeAllForUser(userId, exceptTokenHash, now) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          const query = trx('sessions')
            .where({ user_id: userId })
            .whereNull('revoked_at')
            .where('expires_at', '>', new Date(now))
            .where('absolute_expires_at', '>', new Date(now));
          if (exceptTokenHash) query.whereNot({ token_hash: exceptTokenHash });
          return query.update({ revoked_at: new Date(now) });
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },
  };
}

export function createMysqlSecurityTokenRepository(db: Knex): SecurityTokenRepository {
  const scope: TransactionScope = runInTransaction(db);

  return {
    async createEmailToken(input) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          await trx('email_tokens')
            .where({ user_id: input.userId, purpose: input.purpose as string })
            .whereNull('used_at')
            .whereNull('revoked_at')
            .update({ revoked_at: new Date(input.now) });
          const record: EmailTokenRecord = {
            tokenHash: input.tokenHash,
            userId: input.userId,
            purpose: input.purpose,
            ...(input.newEmail ? { newEmail: input.newEmail } : {}),
            expiresAt: new Date(input.now + input.settings.emailTokenTtlMinutes * 60_000).toISOString(),
          };
          await trx('email_tokens').insert({
            token_hash: input.tokenHash,
            user_id: input.userId,
            purpose: input.purpose,
            new_email: input.newEmail ?? null,
            expires_at: new Date(record.expiresAt),
            used_at: null,
            revoked_at: null,
          });
          return record;
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async findByEmailToken(tokenHash) {
      const row = await db('email_tokens').where({ token_hash: tokenHash }).first('*');
      return row ? rowToEmailToken(row as EmailTokenRow) : null;
    },

    async consumeEmailToken(tokenHash, now) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          // Atomic consumption: one conditional UPDATE — usage unique (concurrent
          // consumptions of the same token, exactly one winner).
          const updated = await trx('email_tokens')
            .where({ token_hash: tokenHash })
            .whereNull('used_at')
            .whereNull('revoked_at')
            .where('expires_at', '>', new Date(now))
            .update({ used_at: new Date(now) });
          if (updated === 0) return null;
          const row = await trx('email_tokens').where({ token_hash: tokenHash }).first('*');
          return rowToEmailToken(row as EmailTokenRow);
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async createPasswordToken(input) {
      return this.replacePendingPasswordToken(input);
    },

    async replacePendingPasswordToken(input) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          await trx('password_tokens')
            .where({ user_id: input.userId })
            .whereNull('used_at')
            .whereNull('revoked_at')
            .update({ revoked_at: new Date(input.now) });
          const record: PasswordTokenRecord = {
            tokenHash: input.tokenHash,
            userId: input.userId,
            expiresAt: new Date(input.now + input.settings.passwordTokenTtlMinutes * 60_000).toISOString(),
          };
          await trx('password_tokens').insert({
            token_hash: input.tokenHash,
            user_id: input.userId,
            expires_at: new Date(record.expiresAt),
            used_at: null,
            revoked_at: null,
          });
          return record;
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },

    async findByPasswordToken(tokenHash) {
      const row = await db('password_tokens').where({ token_hash: tokenHash }).first('*');
      return row ? rowToPasswordToken(row as PasswordTokenRow) : null;
    },

    async consumePasswordToken(tokenHash, now) {
      return withContentionBudget(() =>
        scope(async (trx) => {
          const updated = await trx('password_tokens')
            .where({ token_hash: tokenHash })
            .whereNull('used_at')
            .whereNull('revoked_at')
            .where('expires_at', '>', new Date(now))
            .update({ used_at: new Date(now) });
          if (updated === 0) return null;
          const row = await trx('password_tokens').where({ token_hash: tokenHash }).first('*');
          return rowToPasswordToken(row as PasswordTokenRow);
        })
      ).catch((error: unknown) => {
        throw asAuthenticationError(error);
      });
    },
  };
}

interface SettingsRow {
  session_inactivity_minutes: number;
  session_absolute_hours: number;
  session_remember_days: number;
  lockout_max_attempts: number;
  lockout_minutes: number;
  lockout_auto_unlock: number;
  email_token_ttl_minutes: number;
  password_token_ttl_minutes: number;
  min_password_length: number;
  require_digit: number;
  require_uppercase: number;
  require_special: number;
  updated_at: Date;
}

export function createMysqlSecuritySettingsRepository(db: Knex): SecuritySettingsRepository {
  const scope: TransactionScope = runInTransaction(db);
  let cache: SecuritySettings | null = null;

  return {
    async get() {
      if (cache) return cache;
      const row = await db('security_settings').orderBy('id', 'desc').first('*');
      if (!row) return { ...DEFAULT_SECURITY_SETTINGS, updatedAt: new Date().toISOString() };
      const r = row as SettingsRow;
      cache = {
        sessionInactivityMinutes: Number(r.session_inactivity_minutes),
        sessionAbsoluteHours: Number(r.session_absolute_hours),
        sessionRememberDays: Number(r.session_remember_days),
        lockoutMaxAttempts: Number(r.lockout_max_attempts),
        lockoutMinutes: Number(r.lockout_minutes),
        lockoutAutoUnlock: Number(r.lockout_auto_unlock) === 1,
        emailTokenTtlMinutes: Number(r.email_token_ttl_minutes),
        passwordTokenTtlMinutes: Number(r.password_token_ttl_minutes),
        minPasswordLength: Number(r.min_password_length),
        requireDigit: Number(r.require_digit) === 1,
        requireUppercase: Number(r.require_uppercase) === 1,
        requireSpecial: Number(r.require_special) === 1,
        updatedAt: iso(r.updated_at),
      };
      return cache;
    },

    async save(settings) {
      const updated = new Date();
      await withContentionBudget(() =>
        scope(async (trx) => {
          const existing = await trx('security_settings').orderBy('id', 'desc').first('id');
          if (existing) {
            await trx('security_settings')
              .where({ id: (existing as { id: number }).id })
              .update({
                session_inactivity_minutes: settings.sessionInactivityMinutes,
                session_absolute_hours: settings.sessionAbsoluteHours,
                session_remember_days: settings.sessionRememberDays,
                lockout_max_attempts: settings.lockoutMaxAttempts,
                lockout_minutes: settings.lockoutMinutes,
                lockout_auto_unlock: settings.lockoutAutoUnlock ? 1 : 0,
                email_token_ttl_minutes: settings.emailTokenTtlMinutes,
                password_token_ttl_minutes: settings.passwordTokenTtlMinutes,
                min_password_length: settings.minPasswordLength,
                require_digit: settings.requireDigit ? 1 : 0,
                require_uppercase: settings.requireUppercase ? 1 : 0,
                require_special: settings.requireSpecial ? 1 : 0,
                updated_at: updated,
              });
          } else {
            await trx('security_settings').insert({
              id: 1, // the singleton row
              session_inactivity_minutes: settings.sessionInactivityMinutes,
              session_absolute_hours: settings.sessionAbsoluteHours,
              session_remember_days: settings.sessionRememberDays,
              lockout_max_attempts: settings.lockoutMaxAttempts,
              lockout_minutes: settings.lockoutMinutes,
              lockout_auto_unlock: settings.lockoutAutoUnlock ? 1 : 0,
              email_token_ttl_minutes: settings.emailTokenTtlMinutes,
              password_token_ttl_minutes: settings.passwordTokenTtlMinutes,
              min_password_length: settings.minPasswordLength,
              require_digit: settings.requireDigit ? 1 : 0,
              require_uppercase: settings.requireUppercase ? 1 : 0,
              require_special: settings.requireSpecial ? 1 : 0,
              updated_at: updated,
            });
          }
        })
      );
      cache = { ...settings, updatedAt: updated.toISOString() };
    },
  };
}
