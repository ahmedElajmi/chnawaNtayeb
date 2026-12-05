import type { Knex } from 'knex';
import type {
  MfaChallengeRecord,
  MfaRepository,
  MfaStepUpRecord,
} from '../../authentication/mfa/ports';
import { withContentionBudget } from './errors';

/**
 * The MySQL MFA adapter — the SAME contract as the memory reference; PostgreSQL can
 * implement it verbatim (plain ANSI SQL: INSERT, guarded UPDATE, PK conflicts). The
 * concurrency guarantees live in the SCHEMA:
 * - `mfa_totp_used` PK (user_id, timestep): a second INSERT of the same accepted
 *   timestep fails → the anti-replay is enforced by the database itself;
 * - `mfa_recovery_codes`: a guarded UPDATE (`used_at IS NULL`) consumes a code at most
 *   once, whatever the concurrency;
 * - `mfa_challenges`: same guarded consumption (single use);
 * - activation: one transaction promotes the pending enrollment to the credential.
 */

const ENROLLMENTS = 'mfa_enrollments';
const CREDENTIALS = 'mfa_credentials';
const RECOVERY = 'mfa_recovery_codes';
const TOTP_USED = 'mfa_totp_used';
const CHALLENGES = 'mfa_challenges';
const STEPUPS = 'mfa_stepups';

const dateOf = (ms: number): Date => new Date(ms);

export function createMysqlMfaRepository(db: Knex): MfaRepository {
  return {
    async putEnrollment(userId, record) {
      await withContentionBudget(() =>
        db(ENROLLMENTS)
          .insert({ user_id: userId, secret_box: record.secretBox, created_at: dateOf(record.createdAt) })
          .onConflict('user_id')
          .merge({ secret_box: record.secretBox, created_at: dateOf(record.createdAt) })
      );
    },

    async getEnrollment(userId) {
      const row = await db(ENROLLMENTS).where({ user_id: userId }).first('secret_box', 'created_at');
      return row ? { secretBox: row.secret_box as string, createdAt: (row.created_at as Date).getTime() } : null;
    },

    async activateEnrollment(userId, now) {
      return withContentionBudget(async () => {
        const activated = await db.transaction(async (trx) => {
          const pending = await trx(ENROLLMENTS).where({ user_id: userId }).first('secret_box');
          if (!pending) return 0;
          // Atomic promotion: insert the credential from the pending row, drop the
          // pending row — one transaction, no window without a credential or with two.
          await trx(CREDENTIALS)
            .insert({ user_id: userId, secret_box: pending.secret_box, confirmed_at: dateOf(now) })
            .onConflict('user_id')
            .merge({ secret_box: pending.secret_box, confirmed_at: dateOf(now) });
          await trx(ENROLLMENTS).where({ user_id: userId }).del();
          return 1;
        });
        return activated === 1;
      });
    },

    async getCredential(userId) {
      const row = await db(CREDENTIALS).where({ user_id: userId }).first('secret_box', 'confirmed_at');
      return row ? { secretBox: row.secret_box as string, confirmedAt: (row.confirmed_at as Date).getTime() } : null;
    },

    async deleteCredential(userId) {
      await withContentionBudget(async () => {
        await db(CREDENTIALS).where({ user_id: userId }).del();
        await db(ENROLLMENTS).where({ user_id: userId }).del();
        await db(TOTP_USED).where({ user_id: userId }).del();
      });
    },

    async putRecoveryHashes(userId, hashes, _now) {
      await withContentionBudget(async () => {
        await db.transaction(async (trx) => {
          await trx(RECOVERY).where({ user_id: userId }).del(); // regeneration invalidates all previous codes
          if (hashes.length > 0) {
            await trx(RECOVERY).insert(
              hashes.map((codeHash) => ({ user_id: userId, code_hash: codeHash, used_at: null as Date | null }))
            );
          }
        });
      });
    },

    async countUsableRecoveryHashes(userId) {
      const row = await db(RECOVERY).where({ user_id: userId }).whereNull('used_at').count('* as n').first();
      return Number((row as { n: number | string } | undefined)?.n ?? 0);
    },

    async consumeRecoveryHash(userId, hash, now) {
      const updated = await withContentionBudget(() =>
        db(RECOVERY).where({ user_id: userId, code_hash: hash }).whereNull('used_at').update({ used_at: dateOf(now) })
      );
      return updated === 1; // the guarded UPDATE: one consumption, whatever the race
    },

    async consumeTimestep(userId, timestep) {
      try {
        await withContentionBudget(() =>
          db(TOTP_USED).insert({ user_id: userId, timestep, consumed_at: dateOf(Date.now()) })
        );
        return true; // first reservation wins
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'ER_DUP_ENTRY' || code === '23505') return false; // PK conflict: replay/concurrent
        throw error;
      }
    },

    async putChallenge(record) {
      await withContentionBudget(() =>
        db(CHALLENGES).insert({
          challenge_hash: record.challengeHash,
          user_id: record.userId,
          purpose: record.purpose,
          failures: record.failures,
          expires_at: dateOf(record.expiresAt),
          consumed_at: null,
          created_at: dateOf(Date.now()),
        })
      );
    },

    async getChallenge(challengeHash) {
      // A consumed challenge no longer exists for any finalization (audit R-3).
      const row = await db(CHALLENGES)
        .where({ challenge_hash: challengeHash })
        .whereNull('consumed_at')
        .first('*');
      if (!row) return null;
      return {
        challengeHash,
        userId: row.user_id as string,
        purpose: row.purpose as MfaChallengeRecord['purpose'],
        expiresAt: (row.expires_at as Date).getTime(),
        failures: Number(row.failures ?? 0),
      };
    },

    async consumeChallenge(challengeHash, now) {
      // Guarded single-use consumption: live (not expired), unused, one row only.
      const updated = await withContentionBudget(() =>
        db(CHALLENGES)
          .where({ challenge_hash: challengeHash })
          .whereNull('consumed_at')
          .andWhere('expires_at', '>', dateOf(now))
          .update({ consumed_at: dateOf(now) })
      );
      return updated === 1;
    },

    async recordChallengeFailure(challengeHash, maxFailures) {
      await withContentionBudget(async () => {
        const updated = await db(CHALLENGES)
          .where({ challenge_hash: challengeHash })
          .whereNull('consumed_at')
          .increment('failures', 1);
        if (updated === 0) return;
        // Budget exhausted → the challenge is invalidated on the spot (anti brute-force).
        await db(CHALLENGES).where({ challenge_hash: challengeHash }).where('failures', '>=', maxFailures).del();
      });
    },

    async putStepUp(record) {
      await withContentionBudget(() =>
        db(STEPUPS)
          .insert({ session_token_hash: record.sessionTokenHash, user_id: record.userId, verified_at: dateOf(record.verifiedAt) })
          .onConflict('session_token_hash')
          .merge({ user_id: record.userId, verified_at: dateOf(record.verifiedAt) })
      );
    },

    async getStepUp(sessionTokenHash, now, maxAgeMs) {
      const row = await db(STEPUPS).where({ session_token_hash: sessionTokenHash }).first('*');
      if (!row) return null;
      const record: MfaStepUpRecord = {
        sessionTokenHash,
        userId: row.user_id as string,
        verifiedAt: (row.verified_at as Date).getTime(),
      };
      return now - record.verifiedAt > maxAgeMs ? null : record;
    },

    async deleteStepUpsForUser(userId) {
      await withContentionBudget(() => db(STEPUPS).where({ user_id: userId }).del());
    },
  };
}
