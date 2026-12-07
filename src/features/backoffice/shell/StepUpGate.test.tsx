// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import type { Container } from '@/app/container';
import { LanguageProvider } from '@/app/providers/LanguageContext';
import type { StepUpProofOutcome } from '@/application/backoffice/stepUpRun';
import { runSensitive, setStepUpInterpreter } from '@/application/backoffice/stepUpRun';
import { NotifyProvider } from './NotifyContext';
import { StepUpGate } from './StepUpGate';

const prefs = { language: 'fr' as 'fr' | 'ar' };
let prover: { prove: ReturnType<typeof vi.fn> };

vi.mock('@/app/ContainerContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useStore: () => undefined,
  useContainer: (): Partial<Container> =>
    ({
      stepUpProver: prover,
      preferences: {
        load: () => ({ ...prefs, default_servings: 4, mode: 'light', themeId: '', dietary_filter: 'all' as const }),
        save: () => {},
      },
      i18n: { textsOf: () => ({}), rowsOf: () => [] },
    }) as unknown as Container,
}));

type ProveOutcome = StepUpProofOutcome;

function render(): { root: Root; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <LanguageProvider>
        <NotifyProvider>
          <StepUpGate />
        </NotifyProvider>
      </LanguageProvider>
    )
  );
  return { root, container };
}

const submitForm = (container: HTMLElement, password = 'fixture-Passw0rd-1', code = '123456') => {
  const form = document.querySelector('form')!;
  (form.querySelector('#step-up-password') as HTMLInputElement).value = password;
  (form.querySelector('#step-up-code') as HTMLInputElement).value = code;
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};

const escape = () => {
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
};

beforeEach(() => {
  prefs.language = 'fr';
  prover = {
    prove: vi
      .fn<(request: { password: string; code?: string }) => Promise<ProveOutcome>>()
      .mockResolvedValue({ ok: true } as ProveOutcome),
  };
});
afterEach(() => {
  setStepUpInterpreter(null);
});

describe('StepUpGate (Lot 3: the MFA proof then the EXPLICIT continuation)', () => {
  it('a step-up refusal opens the proof modal (TOTP or recovery code), the MFA success STOPS there', async () => {
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValueOnce({ ok: false, error: 'err:step-up-required' })
      .mockResolvedValueOnce({ ok: true });
    const { root, container } = render();
    let result: { ok: boolean; error?: string } | null = null;
    let settle: (r: { ok: boolean; error?: string } | null) => void = () => {};
    const done = new Promise<{ ok: boolean; error?: string } | null>((r) => (settle = r));
    act(() => {
      void runSensitive(attempt).then((r) => {
        result = r;
        settle(result);
      });
    });
    await act(async () => undefined);
    // The refusal opened the modal; the interrupted write ran EXACTLY once.
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
    // The proof succeeds — and nothing is executed yet (no silent replay).
    submitForm(container);
    await act(async () => undefined);
    expect(prover.prove).toHaveBeenCalledWith({ password: 'fixture-Passw0rd-1', code: '123456' });
    expect(attempt).toHaveBeenCalledTimes(1);
    // The explicit confirmation relaunches the write — a FRESH request.
    const buttons = Array.from(document.querySelectorAll('button'));
    act(() =>
      buttons
        .find((btn) => (btn.textContent ?? '').includes('Continuer'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    );
    await act(async () => done);
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: true });
    expect(document.querySelector('[role=dialog]')).toBeNull(); // modal closed, focus restored
    act(() => root.unmount());
  });

  it('a wrong proof shows an explicit error WITHOUT executing anything; abandon drops the attempt', async () => {
    prover.prove = vi
      .fn<(request: { password: string; code?: string }) => Promise<ProveOutcome>>()
      .mockResolvedValue({ ok: false, reason: 'invalid' } as ProveOutcome);
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValue({ ok: false, error: 'err:step-up-required' });
    const { root, container } = render();
    let resolved: unknown = 'pending';
    const done = runSensitive(attempt).then((r) => (resolved = r));
    await act(async () => undefined); // the refusal opens the modal
    submitForm(container);
    await act(async () => undefined);
    expect(attempt).toHaveBeenCalledTimes(1); // still waiting for the user
    expect(document.querySelector('[role=alert]')!.textContent).toContain('incorrect');
    escape();
    await act(async () => done);
    expect(resolved).toEqual({ ok: false, error: 'err:step-up-required' });
    expect(attempt).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it('a rate-limited proof is presented as such (the window stays server-side)', async () => {
    prover.prove = vi
      .fn<(request: { password: string; code?: string }) => Promise<ProveOutcome>>()
      .mockResolvedValue({ ok: false, reason: 'rate-limited' } as ProveOutcome);
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValue({ ok: false, error: 'err:step-up-required' });
    const { root, container } = render();
    void runSensitive(attempt);
    await act(async () => undefined);
    submitForm(container);
    await act(async () => undefined);
    expect(document.querySelector('[role=alert]')!.textContent).toContain('Trop de tentatives');
    escape();
    act(() => root.unmount());
  });

  it('an expired-session refusal during the proof drops the attempt (no proof can survive)', async () => {
    prover.prove = vi
      .fn<(request: { password: string; code?: string }) => Promise<ProveOutcome>>()
      .mockResolvedValue({ ok: false, reason: 'session-expired' } as ProveOutcome);
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValue({ ok: false, error: 'err:step-up-required' });
    const { root, container } = render();
    let resolved: unknown = 'pending';
    const done = runSensitive(attempt).then((r) => (resolved = r));
    await act(async () => undefined); // the refusal opens the modal
    submitForm(container);
    await act(async () => done);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual({ ok: false, error: 'err:step-up-required' });
    expect(document.querySelector('[role=dialog]')).toBeNull();
    act(() => root.unmount());
  });

  it('accessibility: focus lands on the code input, Tab cycles inside, focus RETURNs on close, and the confirmed stage announces itself and focuses « Continuer »', async () => {
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValueOnce({ ok: false, error: 'err:step-up-required' })
      .mockResolvedValueOnce({ ok: true });
    const { root, container } = render();
    // A REAL trigger keeps the focus (like a save button of the page) — it must get it back.
    const trigger = document.createElement('button');
    trigger.textContent = 'Enregistrer';
    container.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    void runSensitive(attempt);
    await act(async () => undefined);
    // The focus starts on the password input (the primary proof, not the dismiss).
    expect(document.activeElement?.id).toBe('step-up-password');
    const dialog = document.querySelector('[role=dialog]') as HTMLElement;
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input'));
    const first = focusables[0]; // the dismiss (X) button — the DOM-first focusable of the panel
    const last = focusables[focusables.length - 1]; // the submit button
    // Tab on the LAST focusable cycles back to the FIRST (the trap never leaks).
    act(() => {
      last.focus();
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(document.activeElement).toBe(first);
    // Shift+Tab from the FIRST goes back to the LAST.
    act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })));
    expect(document.activeElement).toBe(last);
    submitForm(document.body.parentElement ?? container); // the proof succeeds
    await act(async () => undefined);
    // The proven stage: a live region announces it and the KEYBOARD is on the explicit continuation.
    expect(document.querySelector('[aria-live=polite]')).not.toBeNull();
    const continueBtn = Array.from(dialog.querySelectorAll('button')).find((btn) =>
      (btn.textContent ?? '').includes('Continuer')
    )!;
    expect(document.activeElement).toBe(continueBtn);
    escape();
    await act(async () => undefined); // the abandon resolves the refusal — nothing ran
    expect(attempt).toHaveBeenCalledTimes(1);
    // The focus RETURNED to the trigger of the flow.
    expect(document.activeElement).toBe(trigger);
    act(() => root.unmount());
  });

  it('the labels follow the current language (arabic rendering included)', async () => {
    console.log(
      'DBG body children =',
      document.body.children.length,
      '| dialogs =',
      document.querySelectorAll('#step-up-title').length
    );
    prefs.language = 'ar';
    const attempt = vi
      .fn<() => Promise<{ ok: boolean; error?: string }>>()
      .mockResolvedValue({ ok: false, error: 'err:step-up-required' });
    const { root } = render();
    void runSensitive(attempt);
    await act(async () => undefined);
    expect(document.querySelector('#step-up-title')!.textContent).toBe('التحقق الأمني');
    escape();
    act(() => root.unmount());
  });
});
