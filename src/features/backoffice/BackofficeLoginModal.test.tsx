// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import type { Container } from '@/app/container';
import type { BackofficeLoginResult, FinalizedBackofficeLogin } from '@/application';
import { LanguageProvider } from '@/app/providers/LanguageContext';
import { BackofficeLoginModal } from './BackofficeLoginModal';

const prefs = { language: 'fr' as 'fr' | 'ar' };

interface FakeSession {
  login: ReturnType<typeof vi.fn>;
  finalizeMfaLogin: ReturnType<typeof vi.fn>;
}

let session: FakeSession;

vi.mock('@/app/ContainerContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useStore: () => undefined,
  useContainer: (): Partial<Container> =>
    ({
      backofficeSession: session,
      preferences: {
        load: () => ({ ...prefs, default_servings: 4, mode: 'light', themeId: '', dietary_filter: 'all' as const }),
        save: () => {},
      },
      i18n: { textsOf: () => ({}), rowsOf: () => [] },
    }) as unknown as Container,
}));

function render(): { root: Root; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <LanguageProvider>
        <BackofficeLoginModal isOpen onClose={() => {}} />
      </LanguageProvider>
    )
  );
  return { root, container };
}

/** React controls the inputs: write through the NATIVE value setter (React's value
 *  tracker otherwise ignores a direct assignment) then fire `input`. */
const type = (input: Element, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const submitCredentials = () => {
  const form = document.querySelector('form')!;
  type(form.querySelector('input[type=text]')!, 'manager');
  type(form.querySelector('input[type=password]')!, 'fixture-Passw0rd-1');
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};

const submitCode = (code: string) => {
  const form = document.querySelector('form')!;
  type(form.querySelector('#bo-mfa-code')!, code);
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};

beforeEach(() => {
  prefs.language = 'fr';
  session = {
    login: vi.fn<(u: string, p: string) => Promise<BackofficeLoginResult>>(),
    finalizeMfaLogin: vi.fn<(c: string, k: string) => Promise<FinalizedBackofficeLogin>>(),
  };
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('BackofficeLoginModal (Lot 3: the privileged MFA login is consumable from the UI)', () => {
  it('an enrolled privileged account gets the SECOND FACTOR step — no session before it, finalized by the server', async () => {
    session.login.mockResolvedValue({
      ok: 'mfa-required',
      challenge: 'ch-1',
      purpose: 'verify',
    } as BackofficeLoginResult);
    session.finalizeMfaLogin.mockResolvedValue({ ok: true, cloud: 'connected' } as FinalizedBackofficeLogin);
    const { root } = render();
    submitCredentials();
    await act(async () => undefined);
    // The challenge came back: the credentials form is GONE, the code form stands.
    expect(session.login).toHaveBeenCalledWith('manager', 'fixture-Passw0rd-1');
    expect(document.querySelector('#bo-mfa-code')).not.toBeNull();
    expect(document.querySelector('input[type=password]')).toBeNull();
    // The wrong code: no sign-in, an explicit error, the challenge kept for a retry.
    session.finalizeMfaLogin.mockResolvedValueOnce({ ok: false, error: 'invalid' } as FinalizedBackofficeLogin);
    submitCode('000000');
    await act(async () => undefined);
    expect(session.finalizeMfaLogin).toHaveBeenCalledWith('ch-1', '000000');
    expect(document.querySelector('#bo-mfa-code')).not.toBeNull();
    // The server validates THIS code: the session is created by the server alone.
    session.finalizeMfaLogin.mockResolvedValueOnce({ ok: true, cloud: 'connected' } as FinalizedBackofficeLogin);
    submitCode('123456');
    await act(async () => undefined);
    expect(session.finalizeMfaLogin).toHaveBeenLastCalledWith('ch-1', '123456');
    expect(document.querySelector('#bo-mfa-code')).toBeNull(); // the load ends the MFA step
    act(() => root.unmount());
  });

  it('the labels follow the current language (arabic included) on the MFA step', async () => {
    prefs.language = 'ar';
    session.login.mockResolvedValue({
      ok: 'mfa-required',
      challenge: 'ch-2',
      purpose: 'verify',
    } as BackofficeLoginResult);
    const { root } = render();
    submitCredentials();
    await act(async () => undefined);
    const label = document.querySelector('label[for=bo-mfa-code]')!.textContent ?? '';
    expect(label).not.toBe('');
    expect(label).toMatch(/رمز/); // the arabic variant is the one rendered
    act(() => root.unmount());
  });
});
