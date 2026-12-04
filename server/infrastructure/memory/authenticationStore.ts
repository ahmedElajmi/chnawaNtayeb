/**
 * The in-memory REFERENCE of the Authentication contract (validated cadrage): the single
 * place where every guarantee reads without SQL. The MySQL adapter implements the same
 * behaviors transactionally; the memory one keeps the shared tests meaningful.
 */

import type {
  AuthenticationRecord,
  EmailTokenRecord,
  PasswordTokenRecord,
  SecuritySettings,
  SessionRecord,
} from '@/core/authentication';
import {
  DEFAULT_SECURITY_SETTINGS,
  sessionInvalidReason,
  computeSessionWindow,
  refreshedExpiry,
  tokenExpired,
} from '@/core/authentication';
import { UserRepositoryError, type UserRepository } from '../../user/userRepository';
import { AuthorizationError } from '../../authorization/ports';
import type { SystemRoleStore } from '../../authorization/systemRolePort';
import {
  type AuthenticationRepository,
  type MailSender,
  type RegistrationStore,
  type SecuritySettingsRepository,
  type SecurityTokenRepository,
  type SessionRepository,
} from '../../authentication/ports';

const iso = (ms: number): string => new Date(ms).toISOString();

export interface MemoryAuthStore {
  now: () => number;
  auth: Map<string, AuthenticationRecord>; // by userId
  sessions: Map<string, SessionRecord>; // by tokenHash
  emailTokens: Map<string, EmailTokenRecord>; // by tokenHash
  passwordTokens: Map<string, PasswordTokenRecord>; // by tokenHash
  settings: SecuritySettings | null;
}

export function createMemoryAuthStore(now: () => number = Date.now): MemoryAuthStore {
  return {
    now,
    auth: new Map(),
    sessions: new Map(),
    emailTokens: new Map(),
    passwordTokens: new Map(),
    settings: null,
  };
}

/** The registration composition: user AND credentials, one step (atomic in memory). The
 *  user row is written through the SAME repository instance (its indexes stay coherent)
 *  and the credentials land in the same step — the account is never created without them. */
export function createMemoryRegistration(
  users: UserRepository,
  authStore: MemoryAuthStore,
  /** U3 — the privileged super-admin support (optional): the authorization store and
   *  the system-role store of the SAME memory world. The composition checks the
   *  holders, finds-or-creates the system role and attaches it, atomically. */
  superAdminSupport?: {
    countActiveAdminHolders(): Promise<number>;
    systemRoles: SystemRoleStore;
  }
): RegistrationStore {
  return {
    async registerAccount(input) {
      if (input.superAdmin) {
        if (!superAdminSupport) throw new AuthorizationError('storage-unavailable', 'superAdmin support not wired');
        const holders = await superAdminSupport.countActiveAdminHolders();
        if (holders > 0) throw new AuthorizationError('super-admin-exists');
      }
      const user = await users.create({
        ...(input.user.userId && input.user.userId.length > 0 ? { userId: input.user.userId } : {}),
        username: input.user.username,
        email: input.user.email,
        firstName: input.user.firstName,
        lastName: input.user.lastName,
        ...(input.user.phone ? { phone: input.user.phone } : {}),
        preferredLanguage: input.user.preferredLanguage,
        status: input.user.status,
      });
      authStore.auth.set(user.userId, {
        userId: user.userId,
        passwordPhc: input.passwordPhc,
        failedAttempts: 0,
        updatedAt: iso(input.now),
      });
      const superAdmin = input.superAdmin; // narrowed once for TS and clarity
      if (superAdmin) {
        const support = superAdminSupport as {
          countActiveAdminHolders(): Promise<number>;
          systemRoles: SystemRoleStore;
        };
        let role = await support.systemRoles.findSystemRole();
        if (!role) {
          try {
            role = await support.systemRoles.createSystemRole(superAdmin.systemRoleName, input.now);
          } catch (createError) {
            if (!(createError instanceof AuthorizationError) || createError.code !== 'role-name-taken') throw createError;
            role = await support.systemRoles.findSystemRole(); // concurrent creation: re-read by property
          }
        }
        if (!role) throw new AuthorizationError('storage-unavailable', 'system role missing after collision');
        await support.systemRoles.attachSystemRoleToUser(user.userId, role.roleId, input.now);
      }
      return user;
    },
  };
}

export function createMemoryAuthentication(store: MemoryAuthStore): AuthenticationRepository {
  return {
    async get(userId) {
      return store.auth.get(userId) ?? null;
    },
    async create(userId, passwordPhc, now) {
      if (store.auth.has(userId)) throw new UserRepositoryError('invalid-input', 'exists');
      store.auth.set(userId, { userId, passwordPhc, failedAttempts: 0, updatedAt: iso(now) });
    },
    async recordFailure(userId, settings, now) {
      const auth = store.auth.get(userId);
      if (!auth) throw new UserRepositoryError('unknown-user');
      const attempts = auth.failedAttempts + 1;
      const locked = attempts >= settings.lockoutMaxAttempts;
      let updated: AuthenticationRecord;
      if (locked && settings.lockoutAutoUnlock) {
        // Auto-unlock: the time-lock engages and the counter restarts (legacy convention).
        updated = {
          ...auth,
          failedAttempts: 0,
          lockedUntil: iso(now + settings.lockoutMinutes * 60_000),
          updatedAt: iso(now),
        };
      } else if (locked) {
        // No auto-unlock: the account stays at the threshold until an administrative
        // unlock (the counter is NOT reset — it is the refusal criterion).
        updated = { ...auth, failedAttempts: attempts, updatedAt: iso(now) };
      } else {
        updated = { ...auth, failedAttempts: attempts, updatedAt: iso(now) };
      }
      store.auth.set(userId, updated);
      return updated;
    },
    async recordSuccess(userId, now) {
      const auth = store.auth.get(userId);
      if (!auth) throw new UserRepositoryError('unknown-user');
      const cleared: AuthenticationRecord = { ...auth, failedAttempts: 0, updatedAt: iso(now) };
      delete cleared.lockedUntil; // a successful login clears any stale auto-lock
      store.auth.set(userId, cleared);
    },
    async updatePassword(userId, passwordPhc, now) {
      const auth = store.auth.get(userId);
      if (!auth) throw new UserRepositoryError('unknown-user');
      store.auth.set(userId, { ...auth, passwordPhc, updatedAt: iso(now) });
    },
    async unlockCredentials(userId, now) {
      const auth = store.auth.get(userId);
      if (!auth) return; // no credentials row: nothing to unlock (no-op)
      const cleared: AuthenticationRecord = { ...auth, failedAttempts: 0, updatedAt: iso(now) };
      delete cleared.lockedUntil;
      store.auth.set(userId, cleared);
    },
  };
}

export function createMemorySessions(store: MemoryAuthStore): SessionRepository {
  return {
    async create(input) {
      const window = computeSessionWindow(input.now, input.rememberMe, input.settings);
      const session: SessionRecord = {
        tokenHash: input.tokenHash,
        userId: input.userId,
        rememberMe: input.rememberMe,
        createdAt: iso(input.now),
        lastSeenAt: iso(input.now),
        expiresAt: window.expiresAt,
        absoluteExpiresAt: window.absoluteExpiresAt,
      };
      store.sessions.set(input.tokenHash, session);
      return session;
    },
    async findByHash(tokenHash) {
      return store.sessions.get(tokenHash) ?? null;
    },
    async touch(tokenHash, now, settings) {
      const session = store.sessions.get(tokenHash);
      if (!session) return null;
      const expiresAt = refreshedExpiry(now, session, settings);
      const updated: SessionRecord = { ...session, lastSeenAt: iso(now), expiresAt };
      store.sessions.set(tokenHash, updated);
      return updated;
    },
    async revoke(tokenHash, now) {
      const session = store.sessions.get(tokenHash);
      if (!session) return false;
      if (sessionInvalidReason(session, store.now()) !== null) return false;
      store.sessions.set(tokenHash, { ...session, revokedAt: iso(now) });
      return true;
    },
    async revokeAllForUser(userId, exceptTokenHash, now) {
      let count = 0;
      for (const session of store.sessions.values()) {
        if (session.userId !== userId) continue;
        if (sessionInvalidReason(session, store.now()) !== null) continue;
        if (exceptTokenHash && session.tokenHash === exceptTokenHash) continue;
        store.sessions.set(session.tokenHash, { ...session, revokedAt: iso(now) });
        count += 1;
      }
      return count;
    },
  };
}

export function createMemoryTokens(store: MemoryAuthStore): SecurityTokenRepository {
  return {
    async createEmailToken(input) {
      // One pending demand at a time: the creation atomically revokes the pending ones.
      for (const record of store.emailTokens.values()) {
        if (
          record.userId === input.userId &&
          record.purpose === input.purpose &&
          record.usedAt === undefined &&
          record.revokedAt === undefined
        ) {
          store.emailTokens.set(record.tokenHash, { ...record, revokedAt: iso(input.now) });
        }
      }
      const record: EmailTokenRecord = {
        tokenHash: input.tokenHash,
        userId: input.userId,
        purpose: input.purpose,
        ...(input.newEmail ? { newEmail: input.newEmail } : {}),
        expiresAt: iso(input.now + input.settings.emailTokenTtlMinutes * 60_000),
      };
      store.emailTokens.set(input.tokenHash, record);
      return record;
    },
    async findByEmailToken(tokenHash) {
      return store.emailTokens.get(tokenHash) ?? null;
    },
    async consumeEmailToken(tokenHash, now) {
      const record = store.emailTokens.get(tokenHash);
      if (!record) return null;
      if (record.usedAt !== undefined || record.revokedAt !== undefined) return null;
      if (tokenExpired(record.expiresAt, now)) return null;
      const consumed: EmailTokenRecord = { ...record, usedAt: iso(now) };
      store.emailTokens.set(tokenHash, consumed);
      return consumed;
    },
    async createPasswordToken(input) {
      return this.replacePendingPasswordToken(input);
    },
    async replacePendingPasswordToken(input) {
      for (const record of store.passwordTokens.values()) {
        if (record.userId === input.userId && record.usedAt === undefined && record.revokedAt === undefined) {
          store.passwordTokens.set(record.tokenHash, { ...record, revokedAt: iso(input.now) });
        }
      }
      const record: PasswordTokenRecord = {
        tokenHash: input.tokenHash,
        userId: input.userId,
        expiresAt: iso(input.now + input.settings.passwordTokenTtlMinutes * 60_000),
      };
      store.passwordTokens.set(input.tokenHash, record);
      return record;
    },
    async findByPasswordToken(tokenHash) {
      return store.passwordTokens.get(tokenHash) ?? null;
    },
    async consumePasswordToken(tokenHash, now) {
      const record = store.passwordTokens.get(tokenHash);
      if (!record) return null;
      if (record.usedAt !== undefined || record.revokedAt !== undefined) return null;
      if (tokenExpired(record.expiresAt, now)) return null;
      const consumed: PasswordTokenRecord = { ...record, usedAt: iso(now) };
      store.passwordTokens.set(tokenHash, consumed);
      return consumed;
    },
  };
}

export function createMemorySecuritySettings(store: MemoryAuthStore): SecuritySettingsRepository {
  return {
    async get() {
      if (store.settings) return store.settings;
      return { ...DEFAULT_SECURITY_SETTINGS, updatedAt: iso(store.now()) };
    },
    async save(settings) {
      store.settings = settings;
    },
  };
}

/** The Fake MailSender (validated cadrage): captures the deliveries for the tests and the
 *  diagnostics; never a real transport in U2. */
export interface CapturedMail {
  to: string;
  subject: string;
  body: string;
  at: string;
}

export class FakeMailSender implements MailSender {
  readonly sent: CapturedMail[] = [];

  constructor(private readonly quiet: boolean = true) {}

  async send(input: { to: string; subject: string; body: string }): Promise<void> {
    this.sent.push({ ...input, at: new Date().toISOString() });
    if (!this.quiet) console.log(`[fake-mail] to=${input.to} subject=${input.subject}`);
  }
}
