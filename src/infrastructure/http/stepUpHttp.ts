import { dataHeaders } from './dataApi';
import type { StepUpProofOutcome, StepUpProver } from '@/application/backoffice/stepUpRun';

/**
 * The step-up proof through the server (Lot 3): the SAME endpoint the window uses at
 * login (POST /api/v1/auth/mfa/step-up) — password + TOTP or recovery code, verified
 * against the CURRENT session, recorded server-side against the session token hash.
 * The client never decides anything: it relays, then lets the next business request
 * be revalidated end-to-end.
 */

interface ServerError {
  error?: { code?: string };
}

const reasonOf = (status: number, code: string | undefined): StepUpProofOutcome => {
  if (status === 401 && code === 'SESSION_INVALID') return { ok: false, reason: 'session-expired' };
  if (status === 401) return { ok: false, reason: 'invalid' };
  if (status === 429) return { ok: false, reason: 'rate-limited' };
  return { ok: false, reason: 'unreachable' };
};

export const stepUpHttp: StepUpProver = {
  async prove({ password, code }) {
    if (!password) return { ok: false, reason: 'invalid' };
    try {
      const res = await fetch('/api/v1/auth/mfa/step-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...dataHeaders() },
        body: JSON.stringify({ password, ...(code && code.trim() ? { code: code.trim() } : {}) }),
      });
      if (res.ok) return { ok: true };
      const data = (await res.json().catch(() => ({}))) as ServerError;
      return reasonOf(res.status, data.error?.code);
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
