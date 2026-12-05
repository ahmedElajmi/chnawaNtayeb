/**
 * The in-memory User repository — the contract REFERENCE (project convention): any
 * persistence adapter must reproduce this exact behavior. Uniqueness (username, e-mail)
 * is enforced on the normalized spellings, races included (single-threaded here, the SQL
 * adapter proves it under real concurrency later).
 */

import type { User, UserCreation, UserProfilePatch } from '@/core/user';
import {
  checkUserStatusTransition,
  deriveDisplayName,
  isUserStatus,
  isValidName,
  isValidUserEmail,
  isValidUsername,
  normalizeEmail,
  normalizeName,
  normalizePreferredLanguage,
  normalizeUserPhone,
  normalizeUsername,
} from '@/core/user';
import { UserRepositoryError, type UserRepository } from '../../user/userRepository';

const iso = (ms: number): string => new Date(ms).toISOString();

export interface MemoryUserStore {
  users: Map<string, User>;
  now: () => number;
}

export function createMemoryUserStore(now: () => number = Date.now): MemoryUserStore {
  return { users: new Map(), now };
}

/** Full structural validation of a creation input (the SQL adapter runs the same checks). */
function validatedCreation(input: UserCreation) {
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);
  const firstName = normalizeName(input.firstName);
  const lastName = normalizeName(input.lastName);
  const language = normalizePreferredLanguage(input.preferredLanguage);
  const phone = normalizeUserPhone(input.phone);
  const problems: string[] = [];
  if (!isValidUsername(username)) problems.push('username');
  if (!isValidUserEmail(email)) problems.push('email');
  if (!isValidName(firstName)) problems.push('firstName');
  if (!isValidName(lastName)) problems.push('lastName');
  if (language === null) problems.push('preferredLanguage');
  if (problems.length) throw new UserRepositoryError('invalid-input', problems.join(','));
  return { username, email, firstName, lastName, preferredLanguage: language as string, phone };
}

export function createMemoryUserRepository(store: MemoryUserStore = createMemoryUserStore()): UserRepository {
  const usernameIndex = new Map<string, string>();
  const emailIndex = new Map<string, string>();

  const findByIndex = (index: Map<string, string>, key: string): User | null => {
    const id = index.get(key);
    return id ? (store.users.get(id) ?? null) : null;
  };

  return {
    async get(userId) {
      return store.users.get(userId) ?? null;
    },

    async findByUsername(username) {
      return findByIndex(usernameIndex, normalizeUsername(username));
    },

    async findByEmail(email) {
      return findByIndex(emailIndex, normalizeEmail(email));
    },

    async create(input) {
      const value = validatedCreation(input);
      if (input.userId && store.users.has(input.userId)) {
        throw new UserRepositoryError('invalid-input', 'userId'); // exactly one claimant
      }
      const usernameTaken = usernameIndex.has(value.username);
      const emailTaken = emailIndex.has(value.email);
      if (usernameTaken || emailTaken) {
        throw new UserRepositoryError(usernameTaken ? 'username-taken' : 'email-taken', 'unique');
      }
      const status = input.status ?? 'pending_verification';
      if (!isUserStatus(status)) throw new UserRepositoryError('invalid-input', `status ${String(status)}`);
      const now = iso(store.now());
      const user: User = {
        ...(input.userId ? { userId: input.userId } : {}),
        userId: input.userId ?? `u-mem-${(store.users.size + 1).toString(36)}`,
        username: value.username,
        email: value.email,
        firstName: value.firstName,
        lastName: value.lastName,
        displayName: deriveDisplayName(value.firstName, value.lastName),
        preferredLanguage: value.preferredLanguage,
        status,
        createdAt: now,
        updatedAt: now,
      };
      if (value.phone) user.phone = value.phone;
      store.users.set(user.userId, user);
      usernameIndex.set(user.username, user.userId);
      emailIndex.set(user.email, user.userId);
      return user;
    },

    async updateProfile(userId, patch: UserProfilePatch) {
      const user = store.users.get(userId);
      if (!user) return null;
      const firstName = patch.firstName !== undefined ? normalizeName(patch.firstName) : user.firstName;
      const lastName = patch.lastName !== undefined ? normalizeName(patch.lastName) : user.lastName;
      if (!isValidName(firstName) || !isValidName(lastName)) {
        throw new UserRepositoryError('invalid-input', 'name');
      }
      let phone: string | undefined = user.phone;
      if (patch.phone !== undefined) {
        const normalized = normalizeUserPhone(patch.phone ?? '');
        if (patch.phone !== null && patch.phone !== '' && normalized === undefined) {
          throw new UserRepositoryError('invalid-input', 'phone');
        }
        phone = normalized;
      }
      let language = user.preferredLanguage;
      if (patch.preferredLanguage !== undefined) {
        const normalized = normalizePreferredLanguage(patch.preferredLanguage);
        if (normalized === null) throw new UserRepositoryError('invalid-input', 'preferredLanguage');
        language = normalized;
      }
      const updated: User = {
        ...user,
        firstName,
        lastName,
        displayName: deriveDisplayName(firstName, lastName),
        preferredLanguage: language,
        updatedAt: iso(store.now()),
      };
      if (phone) updated.phone = phone;
      else delete updated.phone; // absent = the field does not exist (contract semantics)
      store.users.set(userId, updated);
      return updated;
    },

    async setStatus(userId, to, now) {
      const user = store.users.get(userId);
      if (!user) return null;
      if (checkUserStatusTransition(user.status, to) !== null) {
        throw new UserRepositoryError('invalid-input', `transition ${user.status} -> ${to}`);
      }
      const updated: User = { ...user, status: to, updatedAt: iso(now) };
      store.users.set(userId, updated);
      return updated;
    },

    async setUsername(userId, username, now) {
      const user = store.users.get(userId);
      if (!user) return null;
      const normalized = normalizeUsername(username);
      if (!isValidUsername(normalized)) throw new UserRepositoryError('invalid-input', 'username');
      const holder = usernameIndex.get(normalized);
      if (holder !== undefined && holder !== userId) throw new UserRepositoryError('username-taken');
      usernameIndex.delete(user.username);
      const updated: User = { ...user, username: normalized, updatedAt: iso(now) };
      store.users.set(userId, updated);
      usernameIndex.set(normalized, userId);
      return updated;
    },

    async setEmail(userId, email, now) {
      const user = store.users.get(userId);
      if (!user) return null;
      const normalized = normalizeEmail(email);
      if (!isValidUserEmail(normalized)) throw new UserRepositoryError('invalid-input', 'email');
      const holder = emailIndex.get(normalized);
      if (holder !== undefined && holder !== userId) throw new UserRepositoryError('email-taken');
      emailIndex.delete(user.email);
      const updated: User = { ...user, email: normalized, updatedAt: iso(now) };
      store.users.set(userId, updated);
      emailIndex.set(normalized, userId);
      return updated;
    },

    async pageUsers({ search, after, limit }) {
      // The directory order is stable: username ascending (unique), keyset by user id.
      // The literal-substring semantics (audit F-2): the needle is lowercase, EVERY
      // compared field is lowercased too — the same case-insensitive alignment as the
      // SQL adapter (LOWER(col) LIKE ? ESCAPE '\').
      const needle = search.trim().toLowerCase();
      const all = [...store.users.values()]
        .filter((u) => {
          if (u.status === 'deleted') return false; // a soft-deleted account leaves the directory
          if (!needle) return true;
          return (
            u.email.toLowerCase().includes(needle) ||
            u.username.toLowerCase().includes(needle) ||
            u.displayName.toLowerCase().includes(needle)
          );
        })
        .sort((a, b) => (a.username < b.username ? -1 : a.username > b.username ? 1 : 0));
      const startIndex = after ? all.findIndex((u) => u.username === after) + 1 : 0;
      const items = all.slice(startIndex, startIndex + limit);
      const nextCursor = startIndex + limit < all.length ? (items[items.length - 1]?.username ?? null) : null;
      return { items, total: all.length, nextCursor };
    },
  };
}
