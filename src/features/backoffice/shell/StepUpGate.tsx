import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BadgeCheck, Loader2, Lock, ShieldCheck, AlertCircle, KeyRound, X } from 'lucide-react';
import { ModalShell } from '@/shared/ui/ModalShell';
import { useContainer } from '@/app/ContainerContext';
import type {
  SensitiveWriteAttempt,
  SensitiveWriteResult,
  StepUpProofOutcome,
} from '@/application/backoffice/stepUpRun';
import { setStepUpInterpreter } from '@/application/backoffice/stepUpRun';
import { useBackofficeText } from '../i18n/useBackofficeText';
import type { BackofficeTexts } from '../i18n/backofficeTexts';
import { useNotify } from './NotifyContext';

/**
 * The assisted step-up continuation (Lot 3): when a sensitive write is refused with
 * `err:step-up-required`, this gate opens a modal that re-proves the identity (password
 * + TOTP or recovery code — the SAME server endpoint as the login), then relaunches the
 * interrupted write ONLY on the user's explicit confirmation ("Continuer l'action").
 * The interruption happens server-side BEFORE any business effect, so relaunching is
 * safe (idempotent writes, conflict-guarded commits). The pending attempt lives in a
 * ref — no payload persisted, dropped outright on abandon, tab close or unmount.
 */

/** The refusal translated in the current language (no detail leaks: one line per reason). */
function proofErrorText(reason: Exclude<StepUpProofOutcome, { ok: true }>['reason'], b: BackofficeTexts): string {
  switch (reason) {
    case 'invalid':
      return b.stepUpErrorInvalid;
    case 'rate-limited':
      return b.stepUpErrorRate;
    case 'session-expired':
      return b.stepUpErrorSession;
    default:
      return b.errUnreachable;
  }
}

interface PendingStepUp {
  attempt: SensitiveWriteAttempt<SensitiveWriteResult>;
  resolve: (result: SensitiveWriteResult | null) => void;
}

interface GateState {
  stage: 'credentials' | 'proven';
  busy: boolean;
  error: string | null;
}

export const StepUpGate: React.FC = () => {
  const { stepUpProver } = useContainer();
  const b = useBackofficeText();
  const notify = useNotify();
  const [pending, setPending] = useState<PendingStepUp | null>(null);
  const [state, setState] = useState<GateState>({ stage: 'credentials', busy: false, error: null });
  const panelRef = useRef<HTMLDivElement>(null);
  const continueRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // The gate is the ONE interpreter of a sensitive write while the backoffice shell mounts.
    setStepUpInterpreter({
      requestProofThen: <R extends SensitiveWriteResult>(attempt: SensitiveWriteAttempt<R>) =>
        new Promise<R | null>((resolve) => {
          restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setPending({
            attempt: attempt as SensitiveWriteAttempt<SensitiveWriteResult>,
            resolve: resolve as (r: SensitiveWriteResult | null) => void,
          });
          setState({ stage: 'credentials', busy: false, error: null });
        }),
    });
    return () => setStepUpInterpreter(null);
  }, []);

  const settle = useCallback((pendingValue: PendingStepUp, result: SensitiveWriteResult | null) => {
    setPending(null);
    setState({ stage: 'credentials', busy: false, error: null });
    pendingValue.resolve(result);
    restoreFocusRef.current?.focus();
  }, []);

  const abandon = useCallback(() => {
    if (pending) settle(pending, null);
  }, [pending, settle]);

  const submitProof = useCallback(
    async (password: string, code: string) => {
      if (!pending || state.busy) return;
      setState({ ...state, busy: true, error: null });
      const outcome = await stepUpProver.prove({ password, code });
      if (outcome.ok) {
        setState({ stage: 'proven', busy: false, error: null });
        // the focus lands on « Continuer l'action » through the effect below —
        // the proven step is announced to screen readers by the live region
      } else if (outcome.reason === 'session-expired') {
        // Session expired mid-flight: the attempt is dropped (the proof would be dead anyway).
        notify(proofErrorText(outcome.reason, b), true);
        settle(pending, null);
      } else {
        setState({ stage: 'credentials', busy: false, error: proofErrorText(outcome.reason, b) });
      }
    },
    [pending, state, stepUpProver, notify, b, settle]
  );

  useEffect(() => {
    // The proven step: the KEYBOARD lands on the only actionable control — the
    // explicit continuation the policy demands (never a silent replay).
    if (pending && state.stage === 'proven') continueRef.current?.focus();
  }, [pending, state.stage]);

  const continueAction = useCallback(async () => {
    if (!pending || state.busy) return;
    setState({ ...state, busy: true, error: null });
    // whatever the follow-up answers: the caller displays it — no second automatic proof, no loop
    const result = await pending.attempt();
    settle(pending, result);
  }, [pending, state, settle]);

  if (!pending) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Keyboard trap (a11y): Tab cycles inside the panel; Escape is handled by ModalShell.
    if (e.key !== 'Tab' || !panelRef.current) return;
    const focusable = panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input, [href]');
    const cycle = Array.prototype.filter.call(
      focusable,
      (el: HTMLElement) => el.offsetParent !== null
    ) as HTMLElement[];
    if (cycle.length === 0) return;
    const first = cycle[0];
    const last = cycle[cycle.length - 1];
    if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
      e.preventDefault();
      last.focus();
    }
  };

  return (
    <ModalShell onDismiss={abandon} backdropClassName="bg-black/70">
      <div
        ref={panelRef}
        onKeyDown={onKeyDown}
        role="dialog"
        aria-modal="true"
        aria-labelledby="step-up-title"
        className="w-full max-w-sm rounded-3xl bg-surface border border-line p-6 shadow-2xl text-ink"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent text-on-accent flex items-center justify-center shadow-md">
              <ShieldCheck className="w-5 h-5 stroke-[2.5]" />
            </div>
            <div>
              <h3 id="step-up-title" className="font-extrabold text-base text-ink">
                {b.stepUpTitle}
              </h3>
              <p className="text-[11px] text-slate-400">{b.stepUpSubtitle}</p>
            </div>
          </div>
          <button
            onClick={abandon}
            aria-label={b.closeMenu}
            className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-400"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {state.error && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{state.error}</span>
          </div>
        )}

        {state.stage === 'credentials' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void submitProof(String(data.get('password') ?? ''), String(data.get('code') ?? ''));
            }}
            className="mt-4 space-y-3.5"
          >
            <div>
              <label htmlFor="step-up-password" className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {b.stepUpPassword}
              </label>
              <div className="relative mt-1">
                <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="step-up-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm rounded-xl bg-card border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-accent"
                  required
                  autoFocus
                />
              </div>
            </div>
            <div>
              <label htmlFor="step-up-code" className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {b.stepUpCode}
              </label>
              <div className="relative mt-1">
                <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="step-up-code"
                  name="code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={32}
                  className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm rounded-xl bg-card border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-400">{b.stepUpCodeHint}</p>
            </div>
            <button
              type="submit"
              disabled={state.busy}
              className="mt-2 w-full py-2.5 rounded-xl bg-accent text-on-accent font-bold text-sm hover:bg-accent-strong transition flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
            >
              {state.busy && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{b.stepUpSubmit}</span>
            </button>
          </form>
        ) : (
          <div className="mt-4 space-y-3">
            {/* The transition to the proven stage is announced to screen readers even
                though the focus moved into the confirmation button. */}
            <p className="sr-only" aria-live="polite">
              {b.stepUpVerifiedHint}
            </p>
            <p className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <BadgeCheck className="w-4 h-4 shrink-0" />
              <span>{b.stepUpVerifiedHint}</span>
            </p>
            <button
              type="button"
              ref={continueRef}
              onClick={() => void continueAction()}
              disabled={state.busy}
              className="w-full py-2.5 rounded-xl bg-accent text-on-accent font-bold text-sm hover:bg-accent-strong transition flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
            >
              {state.busy && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{b.stepUpContinue}</span>
            </button>
          </div>
        )}
      </div>
    </ModalShell>
  );
};
