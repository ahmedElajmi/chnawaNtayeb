import {
  createMemoryAuthStore,
  createMemoryAuthentication,
  createMemoryRegistration,
  createMemorySecuritySettings,
  createMemorySessions,
  createMemoryTokens,
  FakeMailSender,
} from '../infrastructure/memory/authenticationStore';
import { createMemoryUserRepository, createMemoryUserStore } from '../infrastructure/memory/userRepository';
import { createMemoryAuthorizationPort, createMemoryAuthorizationStore } from '../infrastructure/memory/authorizationStore';
import { createUserSessionHttpBridge } from '../authentication/sessionHttp';
import { login } from '../authentication/service';
import { hashPassword } from '../authentication/security';
import { createMemoryMfaRepository } from '../infrastructure/memory/mfaRepository';
import type { MfaServiceDeps } from '../authentication/mfa/ports';
import type { AuthHttpDeps } from '../authentication/httpRoutes';
import type { AuthorizationReadPort } from '../authorization/ports';

/**
 * The shared MEMORY U2/U3 world for the migrated route tests (Lot 2): the SAME contracts
 * the MySQL adapters implement — accounts, opaque sessions, security settings and the
 * U3 authorization port. Tests create ACTIVE accounts and take REAL U2 sessions through
 * the validated `login` service; the legacy HMAC never appears.
 */

export interface U2TestWorld {
  deps: AuthHttpDeps;
  authorization: ReturnType<typeof createMemoryAuthorizationPort>;
  mfa: MfaServiceDeps;
  /** The unified session verifier (the same one production wires). */
  verifyBearerToken: (token: unknown) => Promise<string | null>;
  /** The FULL session resolution (the sensitive-mutation policy guard uses it). */
  verifyBearerSession: import('../authentication/sessionHttp').BearerSessionResolver;
  /** Creates an ACTIVE account (fixtures; the storage generates or accepts the uid). */
  createActiveAccount: (input: {
    userId?: string;
    username: string;
    email?: string;
    password?: string;
    permissions?: string[];
    roleName?: string;
  }) => Promise<{ userId: string; token: string }>;
  /** A real login for an existing account (a second device session). */
  loginAs: (username: string, password: string) => Promise<string>;
}

export function createU2TestWorld(): U2TestWorld {
  const authStore = createMemoryAuthStore();
  const userStore = createMemoryUserStore();
  const users = createMemoryUserRepository(userStore);
  const deps: AuthHttpDeps = {
    users,
    authentication: createMemoryAuthentication(authStore),
    sessions: createMemorySessions(authStore),
    tokens: createMemoryTokens(authStore),
    settings: createMemorySecuritySettings(authStore),
    registration: createMemoryRegistration(users, authStore),
    mail: new FakeMailSender(true),
  };
  const authzStore = createMemoryAuthorizationStore();
  const authorization = createMemoryAuthorizationPort(authzStore, userStore);
  // The MFA world of the harness: a FIXED test key (a fixture, never a production
  // secret) and the privilege decision bound to the same U3 port (fail-closed).
  const mfa: MfaServiceDeps = {
    repository: createMemoryMfaRepository(),
    key: Buffer.from('55'.repeat(32), 'hex'),
    privilegedOf: (userId) => authorization.can(userId, 'authorization.manage'),
    issuer: 'U2 Tests',
  };
  // The SAME binding as production (audit D-1/D-2 — `bindMfaRuntime`): the world handed
  // to `authHttpRoutes` carries its runtime, so a login through ANY app built on this
  // world obeys the MFA policy (a privileged login NEVER yields a bare session).
  deps.mfaRepository = mfa.repository;
  deps.mfa = mfa;
  const verifyBearerToken = createUserSessionHttpBridge({
    users,
    sessions: deps.sessions,
    settings: deps.settings,
  }).verifyBearerToken;
  const { verifyBearerSession } = createUserSessionHttpBridge({
    users,
    sessions: deps.sessions,
    settings: deps.settings,
  });

  const createActiveAccount: U2TestWorld['createActiveAccount'] = async (input) => {
    const created = await deps.registration.registerAccount({
      user: {
        userId: input.userId ?? '',
        username: input.username,
        email: input.email ?? `${input.username}@u2-tests.example`,
        firstName: 'U2',
        lastName: 'Fixture',
        preferredLanguage: 'fr',
        status: 'active',
      },
      passwordPhc: await hashPassword(input.password ?? 'fixture-Passw0rd-1'),
      now: Date.now(),
    });
    if (input.permissions && input.permissions.length > 0) {
      // A dedicated ROLE carrying the listed permissions, granted to this account — the
      // U3 way (the registry validates every permission id; the role is a U3 entity).
      const role = await authorization.createRole(
        input.roleName ?? `fixture-${input.username}`,
        input.permissions,
        Date.now()
      );
      await authorization.grantUserRole(created.userId, role.roleId, Date.now());
    }
    const token = (await login(deps, { username: input.username, password: input.password ?? 'fixture-Passw0rd-1' })).token;
    return { userId: created.userId, token };
  };

  return {
    deps,
    authorization,
    mfa,
    verifyBearerToken,
    verifyBearerSession,
    createActiveAccount,
    loginAs: async (username, password) => (await login(deps, { username, password })).token,
  };
}

export type { AuthorizationReadPort };
