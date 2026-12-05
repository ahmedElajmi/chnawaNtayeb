import { describe, expect, it } from 'vitest';
import { aadFor, openSecret, parseEncryptionKey, sealSecret, SecretBoxError, sha256Hex } from './secretBox';

/** The at-rest encryption of the TOTP secrets: authenticated (AES-256-GCM), versioned,
 *  AAD-bound to the record, fail-closed, and never reversible without the exact key. */

const KEY = Buffer.from('11'.repeat(32), 'hex');

describe('secretBox (AES-256-GCM at rest)', () => {
  it('round-trips a secret only with the same key and the same AAD binding', () => {
    const box = sealSecret('JBSWY3DPEHPK3PXP', KEY, aadFor('u-1', 'credential'));
    expect(box.startsWith('v1.')).toBe(true);
    expect(openSecret(box, KEY, aadFor('u-1', 'credential'))).toBe('JBSWY3DPEHPK3PXP');
    // A record-bound AAD: a box cannot be relocated to another record or field.
    expect(() => openSecret(box, KEY, aadFor('u-2', 'credential'))).toThrow(SecretBoxError);
    expect(() => openSecret(box, KEY, aadFor('u-1', 'enrollment'))).toThrow(SecretBoxError);
  });

  it('refuses a wrong key and a tampered ciphertext (authentication tag)', () => {
    const box = sealSecret('secret-at-rest', KEY, aadFor('u-1', 'credential'));
    const otherKey = Buffer.from('22'.repeat(32), 'hex');
    expect(() => openSecret(box, otherKey, aadFor('u-1', 'credential'))).toThrow(SecretBoxError);
    const parts = box.split('.');
    const tampered = ['v1', parts[1], Buffer.from('tampered').toString('base64url'), parts[3]].join('.');
    expect(() => openSecret(tampered, KEY, aadFor('u-1', 'credential'))).toThrow(SecretBoxError);
  });

  it('is fail-closed on every malformed box', () => {
    expect(() => openSecret('', KEY, 'aad')).toThrow(SecretBoxError);
    expect(() => openSecret('v1.invalid', KEY, 'aad')).toThrow(SecretBoxError);
    expect(() => openSecret('v2.a.b.c', KEY, 'aad')).toThrow(SecretBoxError);
  });

  it('rejects an invalid configured key before any use', () => {
    expect(() => parseEncryptionKey('short')).toThrow(SecretBoxError);
    expect(() => parseEncryptionKey('zz'.repeat(32))).toThrow(SecretBoxError);
    expect(parseEncryptionKey('11'.repeat(32)).length).toBe(32);
  });

  it('produces a fresh IV per sealing (two boxes differ)', () => {
    const a = sealSecret('same-secret', KEY, aadFor('u-1', 'credential'));
    const b = sealSecret('same-secret', KEY, aadFor('u-1', 'credential'));
    expect(a).not.toBe(b);
    expect(openSecret(a, KEY, aadFor('u-1', 'credential'))).toBe('same-secret');
  });

  it('hashes recovery codes with SHA-256 (deterministic, never reversible)', () => {
    expect(sha256Hex('ABCD-EFG')).toBe(sha256Hex('ABCD-EFG'));
    expect(sha256Hex('ABCD-EFG')).not.toBe(sha256Hex('ABCD-EFg'));
  });
});
