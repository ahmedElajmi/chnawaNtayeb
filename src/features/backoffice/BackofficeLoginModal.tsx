import React, { useState } from 'react';
import { ShieldCheck, Lock, User, X, Loader2, AlertCircle, KeyRound } from 'lucide-react';
import type { BackofficeLoginError, FinalizedBackofficeLogin } from '@/application';
import { useContainer } from '@/app/ContainerContext';
import { useLanguage } from '@/app/providers/LanguageContext';
import type { TranslationDictionary } from '@/shared/i18n/translations';
import { ModalShell } from '@/shared/ui/ModalShell';
import { useBackofficeText } from './i18n/useBackofficeText';

/**
 * The privileged login (Lot 3 finalization): the password match does NOT sign in —
 * for an enrolled account the server issues a single-use challenge instead of a
 * token and the modal asks the SECOND FACTOR (TOTP or recovery code), verified by
 * the server only. An enrolment refused by the server surfaces there too: the
 * backoffice never enrols (the standard U2 login flow owns it, fail-closed). */

/** Text of a failed super-admin sign-in, in the current language (the gateway only gives a code). */
const BACKOFFICE_LOGIN_ERRORS: Record<BackofficeLoginError, keyof TranslationDictionary> = {
  unreachable: 'backofficeErrorUnreachable',
  invalid: 'backofficeErrorInvalid',
  'too-many-attempts': 'errorTooManyAttempts',
  unavailable: 'backofficeErrorUnavailable',
};

interface BackofficeLoginModalProps {
  isOpen: boolean;
  /** Cancel (a successful login signs the super-admin in: the backoffice replaces this form) */
  onClose: () => void;
}

export const BackofficeLoginModal: React.FC<BackofficeLoginModalProps> = ({ isOpen, onClose }) => {
  const { backofficeSession } = useContainer();
  const { t } = useLanguage();
  const b = useBackofficeText();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null); // the pending login challenge (never a session)
  const [code, setCode] = useState(''); // the second factor OTP/recovery code (memory only, never stored)
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<BackofficeLoginError | null>(null);

  if (!isOpen) return null;

  const handleResult = (result: FinalizedBackofficeLogin) => {
    if (result.ok) setPassword('');
    else setError(result.error);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    // The server is the only judge: there is no client-side fallback. An enrolled
    // privileged account gets a challenge (NOT a token): the second factor follows.
    const result = await backofficeSession.login(username, password);
    setIsLoading(false);

    if (result.ok === 'mfa-required') {
      setChallenge(result.challenge); // the sign-in flow continues with the code step
    } else {
      handleResult(result);
    }
  };

  const handleMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge) return;
    setIsLoading(true);
    setError(null);
    const result = await backofficeSession.finalizeMfaLogin(challenge, code);
    setIsLoading(false);
    if (result.ok) setChallenge(null);
    handleResult(result);
  };

  return (
    <ModalShell onDismiss={onClose} backdropClassName="bg-black/70">
      <div className="w-full max-w-sm rounded-3xl bg-surface border border-line p-6 shadow-2xl text-ink">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent text-on-accent flex items-center justify-center shadow-md">
              <ShieldCheck className="w-5 h-5 stroke-[2.5]" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-ink">{t.backofficeLoginTitle}</h3>
              <p className="text-[11px] text-slate-400">{t.backofficeLoginSubtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t.settingsClose}
            className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-400"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{t[BACKOFFICE_LOGIN_ERRORS[error]]}</span>
          </div>
        )}

        {challenge && (
          // The single-use challenge is IN HAND: the password step is consumed, the
          // second factor finalizes the sign-in (the server verifies it entirely).
          <form onSubmit={handleMfa} className="mt-4 space-y-3.5">
            <div>
              <label htmlFor="bo-mfa-code" className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {b.loginMfaCode}
              </label>
              <div className="relative mt-1">
                <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="bo-mfa-code"
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={32}
                  className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm rounded-xl bg-card border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-accent"
                  required
                  autoFocus
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-400">{b.loginMfaHint}</p>
            </div>
            <button
              type="submit"
              disabled={isLoading}
              className="mt-2 w-full py-2.5 rounded-xl bg-accent text-on-accent font-bold text-sm hover:bg-accent-strong transition flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
            >
              {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{b.loginMfaSubmit}</span>
            </button>
          </form>
        )}

        {!challenge && (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {t.backofficeLoginUsername}
              </label>
              <div className="relative mt-1">
                <User className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm rounded-xl bg-card border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-accent"
                  required
                  autoFocus
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">{t.accountPassword}</label>
              <div className="relative mt-1">
                <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm rounded-xl bg-card border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-accent"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="mt-2 w-full py-2.5 rounded-xl bg-accent text-on-accent font-bold text-sm hover:bg-accent-strong transition flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
            >
              {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{t.backofficeLoginSubmit}</span>
            </button>
          </form>
        )}
      </div>
    </ModalShell>
  );
};
