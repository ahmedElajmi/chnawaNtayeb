import { describe, expect, it } from 'vitest';
import { TOTP, Secret } from 'otpauth';
import {
  confirmEnrollment,
  createLoginChallenge,
  createSessionAfterMfa,
  disableMfa,
  finalizeChallenge,
  hasRecentStepUp,
  mfaObligationsSatisfied,
  mfaStatus,
  recordChallengeFailure,
  recordStepUp,
  regenerateRecoveryCodes,
  startEnrollment,
  verifyMfaToken,
} from './service';
import { createMemoryMfaRepository } from '../../infrastructure/memory/mfaRepository';
import { createMemoryUserRepository, createMemoryUserStore } from '../../infrastructure/memory/userRepository';
import type { MfaServiceDeps } from './ports';
import { sha256Hex } from './secretBox';

/** The U2 MFA service on the memory reference: enrollment, TOTP verification with
 *  ATOMIC anti-replay, single-use hashed recovery codes, login challenges, step-up. */

const KEY = Buffer.from('33'.repeat(32), 'hex');
const USER = {
  userId: 'u-mfa-1',
  username: 'mfatest',
  email: 'mfa@u2.test',
  firstName: 'Mfa',
  lastName: 'Test',
  displayName: 'Mfa Test',
  preferredLanguage: 'fr',
  status: 'active' as const,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

const world = (now: () => number, privileged: boolean = false): MfaServiceDeps => ({
  repository: createMemoryMfaRepository(),
  key: KEY,
  privilegedOf: async () => privileged,
  issuer: 'Chnawa Tests',
  now,
});

/** A valid TOTP for the enrolled account at the given instant (the test holds the
 *  enrollment secret — the once-shown enrollment answer). */
const codeAt = (secretBase32: string, now: number, offset = 0): string => {
  const totp = new TOTP({
    issuer: 'Chnawa Tests',
    label: USER.email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secretBase32),
  });
  return totp.generate({ timestamp: now + offset * 30_000 });
};

describe('U2 MFA service', () => {
  const T0 = 1_800_000_000_000;

  it('enrolls: a pending secret, confirmed by a valid code, activates atomically', async () => {
    const deps = world(() => T0);
    const started = await startEnrollment(deps, USER, T0);
    expect(started.otpauthUri.startsWith('otpauth://totp/')).toBe(true);
    // Nothing is enrolled before the explicit confirmation.
    expect(await deps.repository.getCredential(USER.userId)).toBeNull();
    const { recoveryCodes } = await confirmEnrollment(deps, USER, codeAt(started.secretBase32, T0), T0);
    expect(recoveryCodes).toHaveLength(10);
    expect((await deps.repository.getCredential(USER.userId))?.secretBox.startsWith('v1.')).toBe(true);
    expect(await deps.repository.getEnrollment(USER.userId)).toBeNull();
  });

  it('an abandoned enrollment leaves NO credential and can be restarted', async () => {
    const deps = world(() => T0);
    await startEnrollment(deps, USER, T0);
    expect(await deps.repository.getCredential(USER.userId)).toBeNull();
    const restarted = await startEnrollment(deps, USER, T0 + 1000); // replaces the pending
    await expect(confirmEnrollment(deps, USER, '000000', T0 + 2000)).rejects.toMatchObject({ code: 'invalid-credentials' });
    const { recoveryCodes } = await confirmEnrollment(deps, USER, codeAt(restarted.secretBase32, T0 + 2000), T0 + 2000);
    expect(recoveryCodes).toHaveLength(10);
  });

  it('verifies a correct code, refuses an invalid one, an expired one and a wrong-secret one', async () => {
    const deps = world(() => T0);
    const started = await startEnrollment(deps, USER, T0);
    await confirmEnrollment(deps, USER, codeAt(started.secretBase32, T0), T0);
    // correct (the NEXT timestep after the confirmation, which consumed its own)
    expect(await verifyMfaToken(deps, USER, codeAt(started.secretBase32, T0, 1), T0 + 35_000)).toBe(true);
    // expired/out-of-window drift: a code THREE periods old is beyond the ±1 window
    expect(await verifyMfaToken(deps, USER, codeAt(started.secretBase32, T0, 1), T0 + 120_000)).toBe(false);
    // wrong shape and wrong secret
    expect(await verifyMfaToken(deps, USER, 'abc', T0)).toBe(false);
    const other = startEnrollment(deps, { ...USER, userId: 'u-mfa-2' }, T0);
    expect(
      await verifyMfaToken(deps, USER, codeAt((await other).secretBase32, T0, 1), T0 + 31_000)
    ).toBe(false); // a code of ANOTHER secret verifies nothing
  });

  it('REPLAYS are refused: the same accepted timestep cannot verify twice (concurrency included)', async () => {
    const deps = world(() => T0);
    const started = await startEnrollment(deps, USER, T0);
    await confirmEnrollment(deps, USER, codeAt(started.secretBase32, T0), T0);
    const code = codeAt(started.secretBase32, T0, 1);
    expect(await verifyMfaToken(deps, USER, code, T0)).toBe(true);
    expect(await verifyMfaToken(deps, USER, code, T0 + 1000)).toBe(false); // replay
    // concurrent double consumption of the SAME timestep: exactly one wins
    const replayDeps = world(() => T0);
    const started2 = await startEnrollment(replayDeps, USER, T0);
    await confirmEnrollment(replayDeps, USER, codeAt(started2.secretBase32, T0), T0);
    const sameTimestep = TOTP.counter({ period: 30, timestamp: T0 }) + 1;
    const [a, b] = await Promise.all([
      replayDeps.repository.consumeTimestep(USER.userId, sameTimestep),
      replayDeps.repository.consumeTimestep(USER.userId, sameTimestep),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const code2 = codeAt(started2.secretBase32, T0, 2); // the NEXT timesteps stay usable
    expect(await verifyMfaToken(replayDeps, USER, code2, T0 + 61_000)).toBe(true);
  });

  it('the recovery codes are one-shot, hashed at rest, and regeneration invalidates the old ones', async () => {
    const deps = world(() => T0);
    const started = await startEnrollment(deps, USER, T0);
    const { recoveryCodes } = await confirmEnrollment(deps, USER, codeAt(started.secretBase32, T0), T0);
    // The usable count comes from hashes; the plain codes never live in storage.
    expect(await deps.repository.countUsableRecoveryHashes(USER.userId)).toBe(10);
    const first = recoveryCodes[0];
    expect(await verifyMfaToken(deps, USER, first, T0)).toBe(true); // a recovery code works
    expect(await verifyMfaToken(deps, USER, first, T0 + 1000)).toBe(false); // single use
    expect(await verifyMfaToken(deps, USER, first.toLowerCase(), T0 + 2000)).toBe(false);
    // regeneration: the old codes are gone
    const fresh = await regenerateRecoveryCodes(deps, USER, T0 + 5000);
    expect(fresh).not.toContain(first);
    expect(await verifyMfaToken(deps, USER, first, T0 + 6000)).toBe(false);
    expect(await verifyMfaToken(deps, USER, fresh[1], T0 + 6000)).toBe(true);
  });

  it('two concurrent consumptions of one recovery code let exactly ONE through', async () => {
    const deps = world(() => T0);
    const started = await startEnrollment(deps, USER, T0);
    const { recoveryCodes } = await confirmEnrollment(deps, USER, codeAt(started.secretBase32, T0), T0);
    const hash = sha256Hex(recoveryCodes[0]);
    const [a, b] = await Promise.all([
      deps.repository.consumeRecoveryHash(USER.userId, hash, T0),
      deps.repository.consumeRecoveryHash(USER.userId, hash, T0),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('the login challenge: single-use, TTL-bounded, failure-budgeted — never a session', async () => {
    let now = T0;
    const deps = world(() => now);
    const { challenge, purpose } = await createLoginChallenge(deps, USER, now);
    expect(purpose).toBe('enroll'); // not enrolled → the login finalizes the enrollment
    // Wrong purpose: an 'enroll' challenge does NOT open a 'verify' finalization.
    await expect(finalizeChallenge(deps, challenge, 'verify', async () => true, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    // Expiry: past the TTL the challenge is dead (the SAME challenge object).
    now = T0 + 6 * 60_000;
    await expect(finalizeChallenge(deps, challenge, 'enroll', async () => true, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    // Failure budget: 5 failed verifications invalidate the challenge.
    now = T0;
    const challenge2 = await createLoginChallenge(deps, USER, now);
    for (let i = 0; i < 5; i++) await recordChallengeFailure(deps, challenge2.challenge, now);
    await expect(finalizeChallenge(deps, challenge2.challenge, 'enroll', async () => true, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    // Single use: the second finalization of the same challenge is refused.
    const challenge3 = await createLoginChallenge(deps, USER, now);
    await finalizeChallenge(deps, challenge3.challenge, 'enroll', async () => true, now);
    await expect(finalizeChallenge(deps, challenge3.challenge, 'enroll', async () => true, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
  });

  // Audit R-3: an occasional wrong code NO LONGER costs the whole login — the challenge
  // stays alive within its atomic budget, and the success consumes it exactly once.
  it('a wrong code keeps the challenge alive (bounded retry); the success consumes it once; concurrency loses', async () => {
    let now = T0;
    const deps = world(() => now);
    const { challenge } = await createLoginChallenge(deps, USER, now);
    // (a) an occasional failure: refused, but the SAME challenge still verifies after.
    await expect(finalizeChallenge(deps, challenge, 'enroll', async () => false, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    expect((await finalizeChallenge(deps, challenge, 'enroll', async () => true, now)).userId).toBe(USER.userId);
    // (b) replay after the success: refused.
    await expect(finalizeChallenge(deps, challenge, 'enroll', async () => true, now)).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    // (c) a rejected `verify` (invalid-credentials) counts against the budget; a
    // storage failure does NOT count and never masks the original error.
    const challenge2 = await createLoginChallenge(deps, USER, now);
    await expect(
      finalizeChallenge(deps, challenge2.challenge, 'enroll', async () => {
        throw Object.assign(new Error('no pending'), { code: 'invalid-credentials' });
      }, now)
    ).rejects.toMatchObject({ code: 'invalid-credentials' });
    await finalizeChallenge(deps, challenge2.challenge, 'enroll', async () => true, now); // budget not exhausted
    const challenge3 = await createLoginChallenge(deps, USER, now);
    await expect(
      finalizeChallenge(deps, challenge3.challenge, 'enroll', async () => {
        throw new Error('storage down');
      }, now)
    ).rejects.toThrow('storage down');
    await finalizeChallenge(deps, challenge3.challenge, 'enroll', async () => true, now); // not counted
    // (d) two concurrent finalizations of one challenge: exactly ONE session.
    const challenge4 = await createLoginChallenge(deps, USER, now);
    const results = await Promise.allSettled([
      finalizeChallenge(deps, challenge4.challenge, 'enroll', async () => true, now),
      finalizeChallenge(deps, challenge4.challenge, 'enroll', async () => true, now),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('step-up proofs are session-bound and age out; a credential change wipes them', async () => {
    let now = T0;
    const deps = world(() => now);
    await recordStepUp(deps, USER.userId, sha256Hex('session-token'), now);
    expect(await hasRecentStepUp(deps, sha256Hex('session-token'), now + 1000)).toBe(true);
    expect(await hasRecentStepUp(deps, sha256Hex('other-session'), now + 1000)).toBe(false);
    now = T0 + 16 * 60_000; // past the 15-minute policy
    expect(await hasRecentStepUp(deps, sha256Hex('session-token'), now)).toBe(false);
    await deps.repository.deleteStepUpsForUser(USER.userId);
    expect(await hasRecentStepUp(deps, sha256Hex('session-token'), T0 + 1000)).toBe(false);
  });

  it('the privilege policy: a privileged account MUST be enrolled (fail-closed), a plain one is free', async () => {
    const privileged = world(() => T0, true);
    expect(await mfaObligationsSatisfied(privileged, USER)).toBe(false); // not enrolled yet
    const started = await startEnrollment(privileged, USER, T0);
    await confirmEnrollment(privileged, USER, codeAt(started.secretBase32, T0), T0);
    expect(await mfaObligationsSatisfied(privileged, USER)).toBe(true);
    const plain = world(() => T0, false);
    expect(await mfaObligationsSatisfied(plain, USER)).toBe(true); // no obligation
  });

  it('disable: refused for a privileged account, allowed for a plain one', async () => {
    const privileged = world(() => T0, true);
    const started = await startEnrollment(privileged, USER, T0);
    await confirmEnrollment(privileged, USER, codeAt(started.secretBase32, T0), T0);
    await expect(disableMfa(privileged, USER, T0)).rejects.toMatchObject({ code: 'forbidden' });
    const plain = world(() => T0, false);
    const started2 = await startEnrollment(plain, USER, T0);
    await confirmEnrollment(plain, USER, codeAt(started2.secretBase32, T0), T0);
    await disableMfa(plain, USER, T0 + 1000);
    expect(await mfaStatus(plain, USER)).toEqual({ enrolled: false, required: false, usableRecoveryCodes: 0 });
  });

  it('WITHOUT the encryption key every MFA flow fails closed (storage-unavailable)', async () => {
    const deps: MfaServiceDeps = { ...world(() => T0), key: null };
    await expect(startEnrollment(deps, USER, T0)).rejects.toMatchObject({ code: 'storage-unavailable' });
    const enrolledDeps = world(() => T0);
    const started = await startEnrollment(enrolledDeps, USER, T0);
    await confirmEnrollment(enrolledDeps, USER, codeAt(started.secretBase32, T0), T0);
    const brokenKey: MfaServiceDeps = { ...enrolledDeps, key: Buffer.from('44'.repeat(32), 'hex') };
    expect(await verifyMfaToken(brokenKey, USER, codeAt(started.secretBase32, T0), T0)).toBe(false);
  });

  it('createSessionAfterMfa records the initial recent re-authentication of the new session', async () => {
    const deps = world(() => T0);
    const { createMemoryAuthStore, createMemorySecuritySettings, createMemorySessions } = await import(
      '../../infrastructure/memory/authenticationStore'
    );
    const store = createMemoryAuthStore();
    const authDeps = {
      users: createMemoryUserRepository(createMemoryUserStore()),
      settings: createMemorySecuritySettings(store),
      sessions: createMemorySessions(store),
      now: () => T0,
    };
    const { token } = await createSessionAfterMfa(authDeps, deps, USER, false, T0);
    expect(await hasRecentStepUp(deps, sha256Hex(token), T0)).toBe(true);
  });
});
