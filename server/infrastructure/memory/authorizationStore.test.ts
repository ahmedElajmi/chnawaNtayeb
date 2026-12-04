/**
 * The Authorization contract executed against the MEMORY reference (always on): the
 * single behavioral specification is shared (see server/authorization/conformity.ts).
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_PERMISSION, ALL_PERMISSIONS, UNLOCK_ACCOUNT_PERMISSION } from '@/core/authorization';
import { createMemoryUserRepository, createMemoryUserStore, type MemoryUserStore } from './userRepository';
import {
  createMemoryAuthorizationPort,
  createMemoryAuthorizationStore,
  createMemorySystemRoleStore,
} from './authorizationStore';
import { authorizationConformity } from '../../authorization/conformity';
import { createMemoryAuthStore, createMemoryAuthentication } from './authenticationStore';
import { unlockAccount } from '../../authentication/service';
import type { AuthenticationRepository } from '../../authentication/ports';

describe('Authorization conformity — MEMORY reference', () => {
  let store: ReturnType<typeof createMemoryAuthorizationStore>;
  let users: MemoryUserStore;
  let counter = 0;
  const now = () => 1_700_000_000_000 + counter * 1000;

  const world = () => {
    store = createMemoryAuthorizationStore(now);
    users = createMemoryUserStore(now);
    counter = 0;
    const repo = createMemoryUserRepository(users);
    const port = createMemoryAuthorizationPort(store, users);
    return {
      deps: { users: repo, port, critical: port.critical, now },
      user: async (index: number) =>
        repo.create({
          username: `u-auth-test-${index}-${counter++}`,
          email: `u-auth-test-${index}-${counter}@example.test`,
          firstName: `Fix${index}`,
          lastName: 'Ture',
          preferredLanguage: 'fr',
          status: 'active',
        }),
      seedRole: async (userId: string, permissions: string[], name: string) => {
        const role = await port.createRole(name, permissions, now());
        await port.grantUserRole(userId, role.roleId, now());
        return role.roleId;
      },
      systemRoleAvailable: true,
      hasRealActiveHolder: false,
      seedSystemRole: async (): Promise<'seeded' | 'unavailable'> => {
        await createMemorySystemRoleStore(store).createSystemRole('super-admin', now());
        return 'seeded';
      },
      cleanup: async () => {
        store.roles.clear();
        store.groups.clear();
        store.rolePermissions.clear();
        store.userRoles.clear();
        store.userGroups.clear();
        store.groupRoles.clear();
      },
    };
  };

  authorizationConformity(world);

  it('confers the WHOLE registry dynamically once a system role exists (privileged seed)', async () => {
    const users2 = createMemoryUserStore(now);
    const store2 = createMemoryAuthorizationStore(now);
    const port2 = createMemoryAuthorizationPort(store2, users2);
    const roles = createMemorySystemRoleStore(store2);
    const superUser = await createMemoryUserRepository(users2).create({
      username: 'u-auth-sys-test',
      email: 'u-auth-sys-test@example.test',
      firstName: 'Sys',
      lastName: 'Teme',
      preferredLanguage: 'fr',
      status: 'active',
    });
    const role = await roles.createSystemRole('super-admin', now());
    await roles.attachSystemRoleToUser(superUser.userId, role.roleId, now());
    // dynamic: EVERY permission of the CURRENT registry — the whole list, not a copy
    expect(await port2.effectivePermissionsFor(superUser.userId)).toEqual([...ALL_PERMISSIONS]);
    expect(await port2.can(superUser.userId, ADMIN_PERMISSION)).toBe(true);
  });

  it('unlockAccount is FAIL-CLOSED and clears the lockout only through the U3 grant (U2+U3)', async () => {
    const authStore = createMemoryAuthStore(now);
    const usersRepo = createMemoryUserRepository(users);
    const authentication: AuthenticationRepository = createMemoryAuthentication(authStore);
    const target = await usersRepo.create({
      username: 'u-auth-unlock-test',
      email: 'u-auth-unlock-test@example.test',
      firstName: 'Lo',
      lastName: 'Cked',
      preferredLanguage: 'fr',
      status: 'active',
    });
    await authentication.create(target.userId, 'phc', now());
    // lock the account: failures past the threshold, no auto-unlock
    const noAutoUnlock = {
      lockoutMaxAttempts: 2,
      lockoutAutoUnlock: false,
      lockoutMinutes: 10,
    } as Parameters<AuthenticationRepository['recordFailure']>[1];
    await authentication.recordFailure(target.userId, noAutoUnlock, now());
    await authentication.recordFailure(target.userId, noAutoUnlock, now());
    const locked = await authentication.get(target.userId);
    expect(locked?.failedAttempts).toBe(2);

    const actor = await usersRepo.create({
      username: 'u-auth-unlock-admin',
      email: 'u-auth-unlock-admin@example.test',
      firstName: 'Ad',
      lastName: 'Min',
      preferredLanguage: 'fr',
      status: 'active',
    });
    const baseDeps = { users: usersRepo, authentication, now };
    // 1) no authorize callback -> forbidden (fail-closed)
    await expect(unlockAccount(baseDeps, actor.userId, target.userId)).rejects.toMatchObject({ code: 'forbidden' });
    // 2) authorize DENIES -> forbidden
    await expect(
      unlockAccount({ ...baseDeps, authorize: async () => false }, actor.userId, target.userId)
    ).rejects.toMatchObject({ code: 'forbidden' });
    // 3) authorize grants authentication.accounts.unlock -> the lock clears
    await unlockAccount(
      { ...baseDeps, authorize: async (_a, p) => p === UNLOCK_ACCOUNT_PERMISSION },
      actor.userId,
      target.userId
    );
    const cleared = await authentication.get(target.userId);
    expect(cleared?.failedAttempts).toBe(0);
    expect(cleared?.lockedUntil).toBeUndefined();
  });
});
