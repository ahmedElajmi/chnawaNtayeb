import { parseEncryptionKey } from './secretBox';

/**
 * The MFA encryption configuration (the SAME pattern as `readMysqlConfig`): the
 * AES-256-GCM key of the TOTP secrets at rest comes from the deployment environment,
 * NEVER from the database (separation of the key and the sealed data). Absent key →
 * the MFA service runs fail-closed (enrollment and verification refuse; the
 * privileged logins can never finalize) — never a degraded bypass.
 */

/**
 * Validity window of a step-up proof, from the deployment environment ONLY (Lot 3):
 * `STEP_UP_TTL_SECONDS`, in whole seconds. Absent → the documented initial value is ONE
 * HOUR (3600 s) — that is the default, never a silent fallback to another duration.
 * A present but invalid value REFUSES the startup (no degraded guess): the proof window
 * is a security policy, it cannot be resolved silently.
 */
export const DEFAULT_STEP_UP_TTL_SECONDS = 3600;

export function readStepUpTtlSeconds(env: { STEP_UP_TTL_SECONDS?: string } = process.env): number {
  const raw = env.STEP_UP_TTL_SECONDS?.trim();
  if (!raw) return DEFAULT_STEP_UP_TTL_SECONDS;
  if (!/^[0-9]+$/.test(raw))
    throw new Error(`STEP_UP_TTL_SECONDS must be a whole number of seconds, got ${JSON.stringify(raw)}.`);
  const seconds = Number.parseInt(raw, 10);
  if (seconds < 60) throw new Error('STEP_UP_TTL_SECONDS must be at least 60 seconds.');
  if (seconds > 86_400) throw new Error('STEP_UP_TTL_SECONDS must be at most 24 hours (86400 seconds).');
  return seconds;
}

export function readMfaEncryptionKey(): Buffer | null {
  const raw = process.env.MFA_ENCRYPTION_KEY?.trim();
  if (!raw) return null; // absent = MFA disabled-by-refusal (fail-closed), never by bypass
  return parseEncryptionKey(raw); // malformed = an explicit startup error (throws)
}
