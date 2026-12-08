import { describe, expect, it } from 'vitest';
import { createU3IdentityResolver, type Identity } from '../authorization/identityHttp';
import { createU2TestWorld, type U2TestWorld } from '../testing/u2World';
import { ADMIN_PERMISSION, CATALOG_PUBLISH_PERMISSION, CONTENT_MANAGE_PERMISSION } from '@/core/authorization';

/**
 * The U3 identity resolver (Lot 2): the subject comes from the U2 opaque session, the
 * rights from the U3 permissions (deny-by-default, freshly read). NO legacy HMAC, NO
 * legacy role mapping — a foreign token and an unprivileged account are visitors.
 */

/** A fake request carrying an Authorization header. */
const request = (token?: string) =>
  ({ headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as import('express').Request;

let world: U2TestWorld;
const identity = (): ReturnType<typeof createU3IdentityResolver> =>
  createU3IdentityResolver({ verifyBearerToken: world.verifyBearerToken, authorization: world.authorization });

describe('createU3IdentityResolver (U2 session + U3 permissions)', () => {
  world = createU2TestWorld();

  it('a visitor (no token) is read-only on the public collections', async () => {
    await expect(identity()(request())).resolves.toEqual({ owner: false, canPublish: false, canManage: false });
  });

  it('a FOREIGN token (no U2 session behind it) is a visitor — no HMAC, no legacy path', async () => {
    await expect(identity()(request('legacy-hmac-or-made-up-token'))).resolves.toEqual({
      owner: false,
      canPublish: false,
      canManage: false,
    });
  });

  it('an authenticated account WITHOUT permissions is still a visitor (deny-by-default)', async () => {
    const { token } = await world.createActiveAccount({ username: 'plain' });
    await expect(identity()(request(token))).resolves.toEqual({
      owner: false,
      canPublish: false,
      canManage: false,
      // GO L1 (additive): the session's uid rides the Identity for the owner-scoped feeds.
      uid: expect.any(String),
    });
  });

  it('the holder of authorization.manage OWNS everything (the administrator)', async () => {
    const { token } = await world.createActiveAccount({
      username: 'chief-admin',
      permissions: [ADMIN_PERMISSION],
      roleName: 'admins',
    });
    await expect(identity()(request(token))).resolves.toEqual({
      owner: true,
      canPublish: true,
      canManage: true,
      uid: expect.any(String),
    });
  });

  it('a publisher publishes but neither manages content nor owns the system', async () => {
    const { token } = await world.createActiveAccount({
      username: 'publisher',
      permissions: [CATALOG_PUBLISH_PERMISSION],
      roleName: 'publishers',
    });
    const view: Identity = await identity()(request(token));
    expect(view).toEqual({ owner: false, canPublish: true, canManage: false, uid: expect.any(String) });
  });

  it('a content manager manages content without publishing the catalog', async () => {
    const { token } = await world.createActiveAccount({
      username: 'manager',
      permissions: [CONTENT_MANAGE_PERMISSION],
      roleName: 'managers',
    });
    await expect(identity()(request(token))).resolves.toEqual({
      owner: false,
      canPublish: false,
      canManage: true,
      uid: expect.any(String),
    });
  });

  it('an UNKNOWN permission is refused by U3 (fail-closed) — no implicit grant', async () => {
    expect(await world.authorization.can('nobody', 'not.a.permission')).toBe(false);
  });
});
