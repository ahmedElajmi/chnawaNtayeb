/**
 * The cryptographic edge of Authentication (GO U2): opaque token generation and hashing.
 * Only the SHA-256 hex reaches any storage — a leaked database reveals no usable token.
 * The password hashing stays the project's existing argon2id hashers (reused, never
 * modified); the parameters are code constants, not configurable business settings.
 */

import crypto from 'crypto';
import { preferredHasher, verifyPassword, needsUpgrade } from '../auth/hashers';
import type { SecuritySettings } from '@/core/authentication';

/** 32 random bytes, base64url — 256 bits of entropy, URL-safe. */
export function generateOpaqueToken(random: (size: number) => Buffer = crypto.randomBytes): string {
  return random(32).toString('base64url');
}

/** The ONLY representation ever stored or compared. */
export function sha256Hex(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function hashPassword(plain: string): Promise<string> {
  return preferredHasher('argon2id').hash(plain);
}

export async function verifyPasswordHash(storedPhc: string, plain: string): Promise<boolean> {
  return verifyPassword(storedPhc, plain);
}

/** Whether a stored hash was produced by another algorithm (lazy migration on login). */
export function passwordNeedsUpgrade(storedPhc: string): boolean {
  return needsUpgrade(storedPhc, 'argon2id');
}

/** The password business criteria (length + classes) from the configurable settings. */
export function passwordMeetsPolicy(plain: string, settings: SecuritySettings): boolean {
  if (plain.length < settings.minPasswordLength) return false;
  if (settings.requireDigit && !/\d/.test(plain)) return false;
  if (settings.requireUppercase && !/[A-Z]/.test(plain)) return false;
  if (settings.requireSpecial && !/[^a-zA-Z0-9]/.test(plain)) return false;
  return true;
}

/** A REAL argon2id hash of an unreachable value: unknown accounts pay the same
 *  verification cost as existing ones (anti-enumeration timing). Computed once. */
let dummyHash: string | null = null;

export async function dummyVerification(): Promise<boolean> {
  dummyHash ??= await hashPassword('not-a-real-password-0123456789');
  return verifyPassword(dummyHash as string, 'wrong');
}
