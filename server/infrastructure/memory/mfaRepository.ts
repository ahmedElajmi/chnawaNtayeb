import type {
  MfaChallengeRecord,
  MfaCredentialRecord,
  MfaEnrollmentRecord,
  MfaRepository,
  MfaStepUpRecord,
} from '../../authentication/mfa/ports';

/**
 * The MEMORY MFA repository — the reference implementation of the contract. The
 * concurrency-critical operations are single synchronous steps on the shared map
 * (Node runs them without interleaving), matching the SQL adapters' atomic
 * statements: PK-conflict insert (timestep), guarded update (recovery code,
 * challenge), atomic promotion (enrollment).
 */

export interface MemoryMfaStore {
  enrollments: Map<string, MfaEnrollmentRecord>;
  credentials: Map<string, MfaCredentialRecord>;
  recovery: Map<string, Map<string, number | null>>; // userId → (hash → usedAt|null)
  timesteps: Map<string, Set<number>>; // userId → consumed timesteps
  challenges: Map<string, MfaChallengeRecord>;
  consumedChallenges: Set<string>;
  stepUps: Map<string, MfaStepUpRecord>; // sessionTokenHash → record
}

export function createMemoryMfaStore(): MemoryMfaStore {
  return {
    enrollments: new Map(),
    credentials: new Map(),
    recovery: new Map(),
    timesteps: new Map(),
    challenges: new Map(),
    consumedChallenges: new Set(),
    stepUps: new Map(),
  };
}

export function createMemoryMfaRepository(store: MemoryMfaStore = createMemoryMfaStore()): MfaRepository {
  const recoveryOf = (userId: string): Map<string, number | null> => {
    let perUser = store.recovery.get(userId);
    if (!perUser) {
      perUser = new Map();
      store.recovery.set(userId, perUser);
    }
    return perUser;
  };

  return {
    async putEnrollment(userId, record) {
      store.enrollments.set(userId, record);
    },

    async getEnrollment(userId) {
      return store.enrollments.get(userId) ?? null;
    },

    async activateEnrollment(userId, now) {
      const pending = store.enrollments.get(userId);
      if (!pending) return false;
      store.credentials.set(userId, { secretBox: pending.secretBox, confirmedAt: now });
      store.enrollments.delete(userId);
      return true;
    },

    async getCredential(userId) {
      return store.credentials.get(userId) ?? null;
    },

    async deleteCredential(userId) {
      store.credentials.delete(userId);
      store.enrollments.delete(userId);
      store.timesteps.delete(userId);
    },

    async putRecoveryHashes(userId, hashes) {
      recoveryOf(userId);
      store.recovery.set(userId, new Map(hashes.map((hash) => [hash, null])));
    },

    async countUsableRecoveryHashes(userId) {
      const perUser = store.recovery.get(userId);
      if (!perUser) return 0;
      return [...perUser.values()].filter((usedAt) => usedAt === null).length;
    },

    async consumeRecoveryHash(userId, hash, now) {
      const perUser = store.recovery.get(userId);
      const usedAt = perUser?.get(hash);
      if (!perUser || usedAt === undefined || usedAt !== null) return false;
      perUser.set(hash, now);
      return true;
    },

    async consumeTimestep(userId, timestep) {
      let used = store.timesteps.get(userId);
      if (!used) {
        used = new Set();
        store.timesteps.set(userId, used);
      }
      if (used.has(timestep)) return false; // replay or concurrent second consumption
      used.add(timestep);
      return true;
    },

    async putChallenge(record) {
      store.challenges.set(record.challengeHash, record);
    },

    async getChallenge(challengeHash) {
      // A consumed challenge no longer exists for any finalization (audit R-3: a
      // replay after a SUCCESS is the same refusal as an unknown challenge).
      if (store.consumedChallenges.has(challengeHash)) return null;
      return store.challenges.get(challengeHash) ?? null;
    },

    async consumeChallenge(challengeHash, now) {
      const record = store.challenges.get(challengeHash);
      if (!record || record.expiresAt <= now) return false;
      if (store.consumedChallenges.has(challengeHash)) return false; // single use
      store.consumedChallenges.add(challengeHash);
      return true;
    },

    async recordChallengeFailure(challengeHash, maxFailures) {
      const record = store.challenges.get(challengeHash);
      if (!record) return;
      record.failures += 1;
      if (record.failures >= maxFailures) store.challenges.delete(challengeHash);
    },

    async putStepUp(record) {
      store.stepUps.set(record.sessionTokenHash, record);
    },

    async getStepUp(sessionTokenHash, now, maxAgeMs) {
      const record = store.stepUps.get(sessionTokenHash);
      if (!record || now - record.verifiedAt > maxAgeMs) return null;
      return record;
    },

    async deleteStepUpsForUser(userId) {
      for (const [hash, record] of store.stepUps) {
        if (record.userId === userId) store.stepUps.delete(hash);
      }
    },
  };
}
