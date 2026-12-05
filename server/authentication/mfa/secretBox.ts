import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The MFA secret box (authenticated encryption at rest, AES-256-GCM — the platform's
 * standard-library primitive, no third-party crypto): the TOTP secret is RECOVERABLE
 * (verification needs it), so it is encrypted, never hashed. The key NEVER lives with
 * the data (deployment configuration — `readMfaConfig`), the box format is versioned
 * for a future key rotation, and every failure is fail-closed (the caller answers
 * `storage-unavailable`, never a degraded read).
 *
 * Box format (opaque string, storage-safe):
 *   `v1.<ivBase64url>.<ciphertextBase64url>.<tagBase64url>`
 * The GCM tag authenticates the ciphertext AND the version/IV framing (AAD).
 */

const KEY_BYTES = 32; // AES-256
const VERSION = 'v1';

export class SecretBoxError extends Error {
  constructor(public reason: string) {
    super(reason);
  }
}

/** Validates the configured key (hex, exactly 256 bits) and returns the raw bytes. */
export function parseEncryptionKey(configured: unknown): Buffer {
  if (typeof configured !== 'string' || configured.trim().length !== KEY_BYTES * 2) {
    throw new SecretBoxError('mfa-key-invalid');
  }
  const normalized = configured.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(normalized)) throw new SecretBoxError('mfa-key-invalid');
  return Buffer.from(normalized, 'hex');
}

/** Derives a stable per-record AAD binding (not a secret — a domain separator). */
export const aadFor = (userId: string, field: string): string => `${VERSION}:${field}:${userId}`;

export function sealSecret(plaintext: string, key: Buffer, aad: string): string {
  if (plaintext.length === 0) throw new SecretBoxError('empty-plaintext');
  const iv = randomBytes(12); // unique per sealing (96-bit GCM nonce)
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), ciphertext.toString('base64url'), tag.toString('base64url')].join('.');
}

export function openSecret(box: string, key: Buffer, aad: string): string {
  const parts = typeof box === 'string' ? box.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretBoxError('box-format');
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Wrong key, tampered box, corrupted framing — always the same opaque failure.
    throw new SecretBoxError('open-failed');
  }
}

/** Constant-time equality for hashes (recovery codes, tokens). */
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
