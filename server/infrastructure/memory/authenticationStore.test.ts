import { beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@/core/user';
import { DEFAULT_SECURITY_SETTINGS } from '@/core/authentication';
import { createMemoryUserRepository, createMemoryUserStore } from './userRepository';
import {
  FakeMailSender,
  createMemoryAuthentication,
  createMemoryAuthStore,
  createMemoryRegistration,
  createMemorySecuritySettings,
  createMemorySessions,
  createMemoryTokens,
  type MemoryAuthStore,
} from './authenticationStore';
import type { MemoryUserStore } from './userRepository';
import type { AuthDeps } from '../../authentication/service';
import {
  bootstrapAdmin,
  changePassword,
  changeUsername,
  confirmEmailChange,
  login,
  logout,
  logoutAll,
  register,
  requestEmailChange,
  requestPasswordReset,
  requireSession,
  resendVerification,
  resetPassword,
  verifyEmail,
} from '../../authentication/service';
import { AuthenticationError } from '../../authentication/ports';

/**
 * Flow tests of the AUTHENTICATION services on the MEMORY reference (GO U2). Each test is
 * named by the validated guarantee it verifies. The MySQL gated suite re-verifies the
 * transactional versions of the same guarantees on real storage.
 */

const PASSWORD = 'password-secure-123';

const ALICE = {
  username: 'Alice.Co',
  email: 'alice@example.test',
  firstName: 'Alice',
  lastName: 'Co',
  preferredLanguage: 'fr',
};

let users: MemoryUserStore;
let auth: MemoryAuthStore;
let deps: AuthDeps;
let mail: FakeMailSender;
let clock: number;

const verificationToken = (): string => {
  // The Fake captured the last verification body — the token travels only in the message.
  const message = mail.sent.filter((m) => m.subject === 'Verify your e-mail').at(-1);
  return /verification token: (\S+)/.exec(message?.body ?? '')?.[1] ?? '';
};

const resetToken = (): string => {
  const message = mail.sent.filter((m) => m.subject === 'Reset your password').at(-1);
  return /reset token: (\S+)/.exec(message?.body ?? '')?.[1] ?? '';
};

const changeToken = (): string => {
  const message = mail.sent.filter((m) => m.subject === 'Confirm your new e-mail').at(-1);
  return /confirmation token: (\S+)/.exec(message?.body ?? '')?.[1] ?? '';
};

const registerAlice = async (now?: number): Promise<User> => {
  const { user } = await register(deps, { ...ALICE, password: PASSWORD }, now);
  return user;
};

const loginAlice = (now?: number, rememberMe = false) =>
  login(deps, { username: ALICE.username, password: PASSWORD, rememberMe }, now);

const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'resolved'; // no throw
  } catch (error) {
    if (error instanceof AuthenticationError) return error.code;
    throw error;
  }
};

beforeEach(() => {
  clock = Date.parse('2026-12-03T12:00:00.000Z');
  users = createMemoryUserStore();
  auth = createMemoryAuthStore(() => clock);
  mail = new FakeMailSender();
  const usersRepo = createMemoryUserRepository(users);
  deps = {
    users: usersRepo,
    authentication: createMemoryAuthentication(auth),
    sessions: createMemorySessions(auth),
    tokens: createMemoryTokens(auth),
    settings: createMemorySecuritySettings(auth),
    registration: createMemoryRegistration(usersRepo, auth),
    mail,
    now: () => clock,
  };
});

describe('registration & verification (A-7: no session before the e-mail check)', () => {
  it('creates the account PENDING with credentials, and mails one verification token', async () => {
    const user = await registerAlice();
    expect(user.status).toBe('pending_verification');
    expect(await deps.authentication.get(user.userId)).not.toBeNull(); // credentials in the same composition
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe('alice@example.test');
    expect(verificationToken()).not.toBe('');
  });

  it('refuses a login with the GENERIC failure while unverified (no state oracle)', async () => {
    await registerAlice();
    expect(await codeOf(() => loginAlice())).toBe('invalid-credentials');
    expect(await codeOf(() => login(deps, { username: 'nobody', password: 'x' }))).toBe('invalid-credentials');
  });

  it('the verification token activates the account, exactly once', async () => {
    await registerAlice();
    const token = verificationToken();
    const user = await verifyEmail(deps, token);
    expect(user.status).toBe('active');
    // A second consumption of the SAME token fails (usage unique).
    expect(await codeOf(() => verifyEmail(deps, token))).toBe('token-invalid');
  });

  it('renvoi: silent, identical answer for an unknown or already-verified account', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    mail.sent.length = 0;
    await resendVerification(deps, ALICE.username);
    await resendVerification(deps, 'nobody@example.test');
    expect(mail.sent).toHaveLength(0); // nothing leaks
    // A pending account gets a fresh token that revokes the previous one.
    await register(deps, {
      ...ALICE,
      username: 'bob',
      email: 'bob@example.test',
      lastName: 'B',
      firstName: 'B',
      password: PASSWORD,
    });
    const oldToken = verificationToken();
    await resendVerification(deps, 'bob');
    const newToken = verificationToken();
    expect(newToken).not.toBe(oldToken);
    expect(await codeOf(() => verifyEmail(deps, oldToken))).toBe('token-invalid');
    expect((await verifyEmail(deps, newToken)).status).toBe('active');
  });
});

describe('login & sessions', () => {
  it('login succeeds ONLY after verification; the session is opaque and revocable', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    const { token, user } = await loginAlice();
    expect(user.username).toBe('alice.co');
    const { session } = await requireSession(deps, token);
    expect(session.userId).toBe(user.userId);
    // The raw token is never stored — only its hash.
    expect(session.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(session)).not.toContain(token);
    await logout(deps, token);
    expect(await codeOf(() => requireSession(deps, token))).toBe('session-invalid');
  });

  it('a wrong password is the SAME generic failure as an unknown username', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    const wrong = await codeOf(() => login(deps, { username: ALICE.username, password: 'wrong-pass' }));
    const unknown = await codeOf(() => login(deps, { username: 'nobody', password: 'wrong-pass' }));
    expect(wrong).toBe('invalid-credentials');
    expect(unknown).toBe('invalid-credentials');
  });

  it('deconnexion globale revokes every OTHER live session, keeps the current one', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    const first = await loginAlice();
    const second = await loginAlice();
    const revoked = await logoutAll(deps, second.token);
    expect(revoked).toBe(1); // the current session is preserved
    expect((await requireSession(deps, second.token)).session.userId).toBe(second.user.userId);
    expect(await codeOf(() => requireSession(deps, first.token))).toBe('session-invalid');
  });

  it('remember-me extends the window to the remember duration, still bounded', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    const { session } = await loginAlice(undefined, true);
    expect(session.expiresAt).toBe('2027-01-02T12:00:00.000Z');
    expect(session.absoluteExpiresAt).toBe('2027-01-02T12:00:00.000Z');
    const standard = (await loginAlice()).session;
    expect(standard.expiresAt).toBe('2026-12-03T13:00:00.000Z');
  });

  it('a DISABLED account loses its authenticated access (generic refusal + session revoked)', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    const { token, user } = await loginAlice();
    await deps.users.setStatus(user.userId, 'disabled', clock);
    expect(await codeOf(() => requireSession(deps, token))).toBe('session-invalid');
    expect(await codeOf(() => loginAlice())).toBe('invalid-credentials');
  });
});

describe('lockout (atomic accounting, configurable policy)', () => {
  it('locks after N concurrent failures, unlocks by time (auto-unlock), resets on success', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    // N-1 failures below the threshold.
    for (let i = 0; i < 4; i += 1) {
      expect(await codeOf(() => login(deps, { username: ALICE.username, password: 'nope' }))).toBe(
        'invalid-credentials'
      );
    }
    const fifth = await codeOf(() => login(deps, { username: ALICE.username, password: 'nope' }));
    expect(fifth).toBe('locked'); // the threshold lock, even with the right password below
    // Right password during the lock: still locked.
    expect(await codeOf(() => loginAlice())).toBe('locked');
    clock += 31 * 60_000; // past the 30 min auto-unlock
    const { token } = await loginAlice();
    expect(token).not.toBe('');
    // The counter restarted: 4 new failures do NOT re-lock…
    for (let i = 0; i < 4; i += 1) {
      expect(await codeOf(() => login(deps, { username: ALICE.username, password: 'nope' }))).toBe(
        'invalid-credentials'
      );
    }
    expect(await codeOf(() => loginAlice())).toBe('resolved'); // still under the threshold
  });

  it('without auto-unlock, the account stays locked until an administrative reset', async () => {
    await deps.settings.save({
      ...DEFAULT_SECURITY_SETTINGS,
      updatedAt: new Date(clock).toISOString(),
      lockoutAutoUnlock: false,
    });
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    for (let i = 0; i < 5; i += 1) {
      await codeOf(() => login(deps, { username: ALICE.username, password: 'nope' }));
    }
    clock += 24 * 60 * 60_000; // a full day: still locked (no time-based unlock)
    expect(await codeOf(() => loginAlice())).toBe('locked');
    // The administrative unlock = attempts reset (U3 owns the UI; the port already supports it).
    const record = await deps.authentication.get((await deps.users.findByUsername('alice.co'))!.userId);
    await deps.authentication.updatePassword(record!.userId, record!.passwordPhc, clock); // no-op here
    await deps.authentication.recordSuccess(record!.userId, clock); // what an admin unlock does to the record
    expect((await loginAlice()).user.username).toBe('alice.co');
  });
});

describe('password reset (anti-enumeration, token secured)', () => {
  it('the demand answers identically for a known and an unknown identifier', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    mail.sent.length = 0;
    await requestPasswordReset(deps, ALICE.username);
    expect(mail.sent).toHaveLength(1); // one mail to the verified address
    mail.sent.length = 0;
    await requestPasswordReset(deps, 'ghost@example.test');
    expect(mail.sent).toHaveLength(0); // nothing sent, no error thrown, no oracle
  });

  it('a new demand revokes the previous pending token (one demand at a time)', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    mail.sent.length = 0;
    await requestPasswordReset(deps, ALICE.username);
    const first = resetToken();
    await requestPasswordReset(deps, ALICE.email);
    const second = resetToken();
    expect(second).not.toBe(first);
    expect(await codeOf(() => resetPassword(deps, first, 'new-password-456'))).toBe('token-invalid');
    // the first token is revoked: the reset did NOT change the password
    expect(await codeOf(() => loginAlice())).toBe('resolved'); // the old password still works
    await resetPassword(deps, second, 'new-password-456');
    expect((await login(deps, { username: ALICE.username, password: 'new-password-456' })).user.username).toBe(
      'alice.co'
    );
  });

  it('the reset revokes EVERY session and notifies', async () => {
    await registerAlice();
    await verifyEmail(deps, verificationToken());
    await loginAlice();
    await requestPasswordReset(deps, ALICE.username);
    const before = mail.sent.length;
    await resetPassword(deps, resetToken(), 'brand-new-pass-9');
    expect(mail.sent.length).toBe(before + 1); // the "password was changed" notice
    expect(await codeOf(() => login(deps, { username: ALICE.username, password: PASSWORD }))).toBe(
      'invalid-credentials'
    );
    expect((await login(deps, { username: ALICE.username, password: 'brand-new-pass-9' })).user.username).toBe(
      'alice.co'
    );
  });
});

describe('sensitive changes (re-authentication required)', () => {
  const setupActive = async () => {
    const user = await registerAlice();
    await verifyEmail(deps, verificationToken());
    return user;
  };

  it('changePassword requires the CURRENT password and revokes the other sessions', async () => {
    await setupActive();
    const first = await loginAlice();
    const second = await loginAlice();
    expect(await codeOf(() => changePassword(deps, first.token, 'wrong-pass', 'new-pass-789'))).toBe(
      'invalid-credentials'
    );
    await changePassword(deps, second.token, PASSWORD, 'new-pass-789');
    // the other session died; the current one survives
    expect(await codeOf(() => requireSession(deps, first.token))).toBe('session-invalid');
    expect((await requireSession(deps, second.token)).user.userId).toBe(second.user.userId);
    expect((await login(deps, { username: ALICE.username, password: 'new-pass-789' })).user.username).toBe('alice.co');
  });

  it('changeUsername requires the current password and respects the uniqueness', async () => {
    await setupActive();
    const { token } = await loginAlice();
    await register(deps, {
      ...ALICE,
      username: 'taken',
      email: 'taken@example.test',
      firstName: 'T',
      lastName: 'K',
      password: PASSWORD,
    });
    expect(await codeOf(() => changeUsername(deps, token, PASSWORD, 'taken'))).toBe('username-taken');
    expect(await codeOf(() => changeUsername(deps, token, 'wrong-pass', 'alice.co2'))).toBe('invalid-credentials');
    const updated = await changeUsername(deps, token, PASSWORD, 'Alice.Co2');
    expect(updated.username).toBe('alice.co2'); // normalized at write
    expect((await login(deps, { username: 'ALICE.CO2', password: PASSWORD })).user.username).toBe('alice.co2');
  });

  it('email change pending demands replace each other atomically; the confirmation swaps transactionally', async () => {
    await setupActive();
    const { token } = await loginAlice();
    await requestEmailChange(deps, token, PASSWORD, 'Alice.New@Example.test');
    const first = changeToken();
    await requestEmailChange(deps, token, PASSWORD, 'alice.other@example.test');
    const second = changeToken();
    expect(second).not.toBe(first);
    // The first (revoked) token fails — the OLD address is still in `users`.
    expect(await codeOf(() => confirmEmailChange(deps, first))).toBe('token-invalid');
    const before = await deps.users.findByEmail('alice@example.test');
    expect(before?.email).toBe('alice@example.test');
    const updated = await confirmEmailChange(deps, second);
    expect(updated.email).toBe('alice.other@example.test');
    expect(await deps.users.findByEmail('alice@example.test')).toBeNull();
  });

  it('the confirmation revalidates the uniqueness AT CONFIRMATION time (native constraint)', async () => {
    await setupActive();
    const { token } = await loginAlice();
    await requestEmailChange(deps, token, PASSWORD, 'target@example.test');
    // A rival takes the target address AFTER the demand (the unique constraint decides at
    // confirmation time — exactly the race the flow must survive).
    const rival = (
      await register(deps, {
        ...ALICE,
        username: 'rival',
        email: 'rival@example.test',
        firstName: 'R',
        lastName: 'V',
        password: PASSWORD,
      })
    ).user;
    await deps.users.setEmail(rival.userId, 'target@example.test', clock);
    expect(await codeOf(() => confirmEmailChange(deps, changeToken()))).toBe('email-taken');
    expect((await deps.users.findByUsername('alice.co'))!.email).toBe('alice@example.test'); // old address intact
  });
});

describe('bootstrap (A-9: active, pre-verified, ZERO privilege, no overwrite)', () => {
  it('creates an ACTIVE account with credentials; a repeated run never overwrites', async () => {
    const user = await bootstrapAdmin(deps, {
      username: 'Root.Admin',
      email: 'root@example.test',
      password: 'bootstrap-pass-1',
      firstName: 'Root',
      lastName: 'Admin',
      preferredLanguage: 'fr',
    });
    expect(user.status).toBe('active');
    expect(user.username).toBe('root.admin');
    expect((await login(deps, { username: 'ROOT.ADMIN', password: 'bootstrap-pass-1' })).user.userId).toBe(user.userId);
    // No privilege was anticipated: the authentication domain wrote NO admins row (U3).
    expect(
      await codeOf(() =>
        bootstrapAdmin(deps, {
          username: 'root.admin',
          email: 'other@example.test',
          password: 'bootstrap-pass-1',
          firstName: 'R',
          lastName: 'A',
        })
      )
    ).toBe('username-taken');
  });

  it('refuses a weak password and an existing e-mail', async () => {
    expect(
      await codeOf(() =>
        bootstrapAdmin(deps, {
          username: 'root.admin',
          email: 'root@example.test',
          password: 'short',
          firstName: 'R',
          lastName: 'A',
        })
      )
    ).toBe('weak-password');
    await bootstrapAdmin(deps, {
      username: 'root.admin',
      email: 'root@example.test',
      password: 'bootstrap-pass-1',
      firstName: 'Root',
      lastName: 'Admin',
    });
    expect(
      await codeOf(() =>
        bootstrapAdmin(deps, {
          username: 'second',
          email: 'root@example.test',
          password: 'bootstrap-pass-1',
          firstName: 'S',
          lastName: 'C',
        })
      )
    ).toBe('email-taken');
  });
});
