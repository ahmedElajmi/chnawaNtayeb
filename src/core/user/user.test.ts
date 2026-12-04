import { describe, expect, it } from 'vitest';
import {
  canTransitionUserStatus,
  checkUserStatusTransition,
  deriveDisplayName,
  isValidName,
  isValidUserEmail,
  isValidUsername,
  normalizeEmail,
  normalizeName,
  normalizeUsername,
  normalizeUserPhone,
  normalizePreferredLanguage,
  sameUsername,
} from './index';

describe('username rules (A-3)', () => {
  it('normalizes every spelling to the one lowercase stored form', () => {
    expect(normalizeUsername('  Alice.Co  ')).toBe('alice.co');
    expect(normalizeUsername('ALICE')).toBe('alice');
  });

  it('accepts 3–32 characters, alphanumeric first and last', () => {
    expect(isValidUsername('abc')).toBe(true);
    expect(isValidUsername('a.c-d_e1')).toBe(true);
    expect(isValidUsername('12345678901234567890123456789012')).toBe(true); // 32
  });

  it('accepts any case through normalization (A-3: case-insensitive)', () => {
    // The caller may pass any spelling: the normalized form is the stored one.
    expect(normalizeUsername('Abc')).toBe('abc');
    expect(isValidUsername('Abc')).toBe(true);
    expect(isValidUsername('  ALICE.CO  ')).toBe(true);
  });

  it('rejects wrong shapes', () => {
    expect(isValidUsername('ab')).toBe(false); // too short
    expect(isValidUsername('123456789012345678901234567890123')).toBe(false); // 33
    expect(isValidUsername('.abc')).toBe(false); // leading separator
    expect(isValidUsername('abc.')).toBe(false); // trailing separator
    expect(isValidUsername('ab c')).toBe(false); // space
    expect(isValidUsername('')).toBe(false);
    expect(isValidUsername(null)).toBe(false);
  });

  it('compares through the normalized form only', () => {
    expect(sameUsername('Alice', 'alice')).toBe(true);
    expect(sameUsername('alice', 'bob')).toBe(false);
    expect(sameUsername('', '')).toBe(false);
  });
});

describe('field validations', () => {
  it('normalizes the e-mail (trim + lowercase) and validates the shape', () => {
    expect(normalizeEmail('  User@Example.COM ')).toBe('user@example.com');
    expect(isValidUserEmail('user@example.co')).toBe(true);
    expect(isValidUserEmail('not-an-email')).toBe(false);
    expect(isValidUserEmail('a@b')).toBe(false);
  });

  it('keeps names trimmed, non-empty, capped at 50', () => {
    expect(normalizeName('  Amine ')).toBe('Amine');
    expect(normalizeName('x'.repeat(60))).toHaveLength(50);
    expect(isValidName('Amine')).toBe(true);
    expect(isValidName('   ')).toBe(false);
    expect(isValidName(null)).toBe(false);
  });

  it('normalizes the phone to E.164 and keeps it optional', () => {
    expect(normalizeUserPhone(' +216 20 123 456 ')).toBe('+21620123456');
    expect(normalizeUserPhone('')).toBeUndefined();
    expect(normalizeUserPhone(undefined)).toBeUndefined();
    expect(normalizeUserPhone('nope')).toBeUndefined();
  });

  it('accepts only the app languages, obligatory', () => {
    expect(normalizePreferredLanguage('fr')).toBe('fr');
    expect(normalizePreferredLanguage(' derja_ar ')).toBe('derja_ar');
    expect(normalizePreferredLanguage('de')).toBeNull();
    expect(normalizePreferredLanguage('')).toBeNull();
    expect(normalizePreferredLanguage(undefined)).toBeNull();
  });
});

describe('display name derivation', () => {
  it('joins the first and last names with one space', () => {
    expect(deriveDisplayName('Amine', 'Ben Salah')).toBe('Amine Ben Salah');
    expect(deriveDisplayName('  Amine ', ' SALAH ')).toBe('Amine SALAH');
  });

  it('never produces an empty display name from valid parts', () => {
    expect(deriveDisplayName('A', 'B')).toBe('A B');
  });
});

describe('socle status transitions (U1 — socle only)', () => {
  it('authorizes the documented transitions', () => {
    expect(canTransitionUserStatus('pending_verification', 'active')).toBe(true); // verification (U2)
    expect(canTransitionUserStatus('pending_verification', 'disabled')).toBe(true); // admin
    expect(canTransitionUserStatus('active', 'disabled')).toBe(true); // admin
    expect(canTransitionUserStatus('active', 'deleted')).toBe(true); // admin soft delete
    expect(canTransitionUserStatus('disabled', 'active')).toBe(true); // admin reactivation
    expect(canTransitionUserStatus('disabled', 'deleted')).toBe(true); // admin
    expect(canTransitionUserStatus('pending_verification', 'deleted')).toBe(true); // admin
    expect(canTransitionUserStatus('deleted', 'active')).toBe(true); // admin restoration
  });

  it('refuses the others', () => {
    expect(canTransitionUserStatus('active', 'pending_verification')).toBe(false);
    expect(canTransitionUserStatus('deleted', 'disabled')).toBe(false);
    expect(canTransitionUserStatus('deleted', 'deleted')).toBe(false);
    expect(canTransitionUserStatus('active', 'active')).toBe(false);
  });

  it('reports a stable reason for every refusal', () => {
    expect(checkUserStatusTransition('active', 'pending_verification')).toBe('forbidden-transition');
    expect(checkUserStatusTransition('active', 'active')).toBe('same-status');
    expect(checkUserStatusTransition('nope' as never, 'active')).toBe('unknown-status');
    expect(checkUserStatusTransition('active', 'active') !== null).toBe(true);
  });
});
