import { parseEncryptionKey } from './secretBox';

/**
 * The MFA encryption configuration (the SAME pattern as `readMysqlConfig`): the
 * AES-256-GCM key of the TOTP secrets at rest comes from the deployment environment,
 * NEVER from the database (separation of the key and the sealed data). Absent key →
 * the MFA service runs fail-closed (enrollment and verification refuse; the
 * privileged logins can never finalize) — never a degraded bypass.
 */

export function readMfaEncryptionKey(): Buffer | null {
  const raw = process.env.MFA_ENCRYPTION_KEY?.trim();
  if (!raw) return null; // absent = MFA disabled-by-refusal (fail-closed), never by bypass
  return parseEncryptionKey(raw); // malformed = an explicit startup error (throws)
}
