/**
 * The User application services (GO U1): consultation and profile modification over the
 * repository port. No HTTP, no endpoint (U5), no Authentication (U2). Normalization is a
 * BUSINESS rule — applied here, before the port; the adapters only validate shapes.
 */

import type { User, UserCreation, UserProfilePatch, UserStatusValue } from '@/core/user';
import {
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
import { newUserId } from './userId';
import { UserRepositoryError, type UserRepository } from './userRepository';

/** Creates a user (the Authentication inscription of U2 will build on this). The id keeps
 *  the project's existing generator and format; the display name is always derived. */
export async function createUser(
  repository: UserRepository,
  input: UserCreation & { userId?: string },
  now: number = Date.now()
): Promise<User> {
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);
  const firstName = normalizeName(input.firstName);
  const lastName = normalizeName(input.lastName);
  const phone = normalizeUserPhone(input.phone);
  const language = normalizePreferredLanguage(input.preferredLanguage);
  const problems: string[] = [];
  if (!isValidUsername(username)) problems.push('username');
  if (!isValidUserEmail(email)) problems.push('email');
  if (!isValidName(firstName)) problems.push('firstName');
  if (!isValidName(lastName)) problems.push('lastName');
  if (language === null) problems.push('preferredLanguage');
  const status = input.status ?? 'pending_verification';
  if (!isUserStatus(status)) problems.push('status');
  if (problems.length) throw new UserRepositoryError('invalid-input', problems.join(','));
  const userId = input.userId && input.userId.length > 0 ? input.userId : newUserId(now);
  return repository.create({
    userId,
    username,
    email,
    firstName,
    lastName,
    ...(phone ? { phone } : {}),
    preferredLanguage: language as string,
    status: status as UserStatusValue,
  });
}

/** The profile of a user, null when absent. */
export function getProfile(repository: UserRepository, userId: string): Promise<User | null> {
  return repository.get(userId);
}

/** Replaces the editable identity fields; the display name is re-derived. Null when the
 *  user is unknown. The username/e-mail/status are NOT patchable here (U2/U4 flows). */
export async function updateProfile(
  repository: UserRepository,
  userId: string,
  patch: UserProfilePatch
): Promise<User | null> {
  const normalized: UserProfilePatch = {};
  if (patch.firstName !== undefined) normalized.firstName = normalizeName(patch.firstName);
  if (patch.lastName !== undefined) normalized.lastName = normalizeName(patch.lastName);
  if (patch.phone !== undefined) {
    if (patch.phone === null || patch.phone.trim() === '')
      normalized.phone = null; // clearing
    else {
      const phone = normalizeUserPhone(patch.phone);
      if (phone === undefined) throw new UserRepositoryError('invalid-input', 'phone');
      normalized.phone = phone;
    }
  }
  if (patch.preferredLanguage !== undefined) {
    const language = normalizePreferredLanguage(patch.preferredLanguage);
    if (language === null) throw new UserRepositoryError('invalid-input', 'preferredLanguage');
    normalized.preferredLanguage = language;
  }
  if (normalized.firstName !== undefined && !isValidName(normalized.firstName)) {
    throw new UserRepositoryError('invalid-input', 'firstName');
  }
  if (normalized.lastName !== undefined && !isValidName(normalized.lastName)) {
    throw new UserRepositoryError('invalid-input', 'lastName');
  }
  return repository.updateProfile(userId, normalized);
}
