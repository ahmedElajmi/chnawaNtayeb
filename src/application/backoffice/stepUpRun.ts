/**
 * The assisted step-up continuation (Lot 3): when a sensitive write is refused with
 * `err:step-up-required` (the R-2/R-2' policy), the UI offers an MFA re-verification
 * modal, then the USER explicitly relaunches the interrupted write — no mutation is
 * ever replayed silently and no payload is kept anywhere (the attempt is a closure,
 * alive only in this flow's memory).
 *
 * Framework-free: the HTTP adapters call `runSensitive`; the backoffice shell binds a
 * modal-based interpreter at mount (`setStepUpInterpreter`). Without a mounted shell
 * (public site, tests) the attempt simply runs once — the server's refusal decides.
 */

/** The shape every write result shares (WriteResult, WorkspaceWriteResult, booleans kept apart). */
export interface SensitiveWriteResult {
  ok: boolean;
  /** The store error codes (`err:…`) — `err:step-up-required` triggers the modal. */
  error?: string;
}

/** The interrupted write, as a closure: re-invoking it issues a FRESH request that the
 *  server revalidates entirely (U2 session, U3 permissions, proof, business rules). */
export type SensitiveWriteAttempt<R extends SensitiveWriteResult> = () => Promise<R>;

/**
 * What the UI binds. Returns the RETRIED write's result, or `null` when the user
 * abandoned (the original refusal is then returned untouched). The interpreter owns
 * the whole modal flow: MFA proof, explicit confirmation, single retry, expiry.
 */
export interface StepUpInterpreter {
  requestProofThen<R extends SensitiveWriteResult>(attempt: SensitiveWriteAttempt<R>): Promise<R | null>;
}

let interpreter: StepUpInterpreter | null = null;

/** Binds (or unbinds with `null`) the backoffice shell's modal — once, at mount. */
export function setStepUpInterpreter(value: StepUpInterpreter | null): void {
  interpreter = value;
}

/** Runs a sensitive write through the mounted interpreter: first attempt straight,
 *  and exactly ONE assisted retry after a successful proof (a second refusal comes
 *  back to the caller as a plain error — no loop, no silent replay). */
export async function runSensitive<R extends SensitiveWriteResult>(attempt: SensitiveWriteAttempt<R>): Promise<R> {
  const first = await attempt();
  if (first.ok || first.error !== 'err:step-up-required' || !interpreter) return first;
  const retried = await interpreter.requestProofThen(attempt);
  return retried ?? first;
}

/** The outcome of the MFA proof itself (the modal translates these). */
export type StepUpProofOutcome =
  { ok: true } | { ok: false; reason: 'invalid' | 'rate-limited' | 'session-expired' | 'unreachable' };

/** The proof port: a password + a second factor (TOTP or a recovery code) verified by
 *  the server against the CURRENT session (POST /api/v1/auth/mfa/step-up). */
export interface StepUpProver {
  prove(request: { password: string; code?: string }): Promise<StepUpProofOutcome>;
}
