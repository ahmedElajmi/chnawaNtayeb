import { describe, expect, it } from 'vitest';
import {
  createMemoryAuthStore,
  createMemorySessions,
} from '../infrastructure/memory/authenticationStore';
import { createMemoryUserRepository } from '../infrastructure/memory/userRepository';
import { createUserSessionHttpBridge } from './sessionHttp';
import { generateOpaqueToken, sha256Hex } from './security';
import { DEFAULT_SECURITY_SETTINGS } from '@/core/authentication';

/**
 * The U2 session HTTP bridge (Lot 1 UNIFIED): the bridge DELEGATES to the U2 service
 * `requireSession` — unknown tokens, revoked sessions, the idle window, the absolute
 * window AND the ACCOUNT STATUS are verified there. Built on the memory reference of
 * the U2 repositories — the SAME contract the MySQL adapter implements.
 */

const now = () => 1_700_000_000_000;
const settings = { ...DEFAULT_SECURITY_SETTINGS, sessionInactivityMinutes: 60, sessionAbsoluteHours: 24 } as never;
const OWNER = 'u-owner';

/** One harness = ONE coherent memory store shared by the users, sessions and bridge. */
function build() {
  const store = createMemoryAuthStore(now);
  const sessions = createMemorySessions(store);
  const users = createMemoryUserRepository();
  const bridge = createUserSessionHttpBridge({
    users,
    sessions,
    settings: { get: async () => settings, save: async () => undefined },
    now,
  }).verifyBearerToken;
  /** Creates the owner account ONCE (active by default) and returns a live session token. */
  const seed = async (status: 'active' | 'pending_verification' = 'active', overrides?: Partial<Record<string, unknown>>) => {
    if (!(await users.get(OWNER))) {
      await users.create({
        username: 'owner',
        email: 'owner@example.test',
        firstName: 'Ow',
        lastName: 'Ner',
        preferredLanguage: 'fr',
        status,
        userId: OWNER,
      });
    }
    const token = generateOpaqueToken();
    store.sessions.set(sha256Hex(token), {
      tokenHash: sha256Hex(token),
      userId: OWNER,
      rememberMe: false,
      createdAt: new Date(now()).toISOString(),
      lastSeenAt: new Date(now()).toISOString(),
      expiresAt: new Date(now() + 60 * 60_000).toISOString(),
      absoluteExpiresAt: new Date(now() + 24 * 60 * 60_000).toISOString(),
      ...overrides,
    } as never);
    return token;
  };
  return { store, sessions, users, bridge, seed };
}

describe('the U2 session HTTP bridge (unified on requireSession)', () => {
  it('resolves a live session of an ACTIVE account to its owner id', async () => {
    const { bridge, seed } = build();
    const token = await seed();
    expect(await bridge(token)).toBe(OWNER);
  });

  it('refuses a session whose account does not exist (no user, no access)', async () => {
    const { store, bridge } = build();
    // A live session row with NO account behind it:
    const token = generateOpaqueToken();
    store.sessions.set(sha256Hex(token), {
      tokenHash: sha256Hex(token),
      userId: 'u-ghost',
      rememberMe: false,
      createdAt: new Date(now()).toISOString(),
      lastSeenAt: new Date(now()).toISOString(),
      expiresAt: new Date(now() + 60 * 60_000).toISOString(),
      absoluteExpiresAt: new Date(now() + 24 * 60 * 60_000).toISOString(),
    } as never);
    expect(await bridge(token)).toBeNull();
  });

  it('refuses a session whose account is NOT active (pending — the status is checked)', async () => {
    const { bridge, seed } = build();
    const token = await seed('pending_verification');
    expect(await bridge(token)).toBeNull();
  });

  it('refuses an unknown token, an empty token and a non-string token (fail-closed)', async () => {
    const { bridge } = build();
    expect(await bridge(generateOpaqueToken())).toBeNull();
    expect(await bridge('')).toBeNull();
    expect(await bridge(undefined as never)).toBeNull();
  });

  it('refuses a revoked session', async () => {
    const { bridge, seed } = build();
    const token = await seed('active', { revokedAt: new Date(now()).toISOString() });
    expect(await bridge(token)).toBeNull();
  });

  it('refuses an idle-expired session and a session past its absolute window', async () => {
    const { bridge, seed } = build();
    const idle = await seed('active', { expiresAt: new Date(now() - 1_000).toISOString() });
    const absolute = await seed('active', {
      expiresAt: new Date(now() + 60 * 60_000).toISOString(),
      absoluteExpiresAt: new Date(now() - 1_000).toISOString(),
    });
    expect(await bridge(idle)).toBeNull();
    expect(await bridge(absolute)).toBeNull();
  });

  it('slides the idle window on activity (touch) while staying bounded by the absolute', async () => {
    const { store, bridge, seed } = build();
    const token = await seed();
    expect(await bridge(token)).toBe(OWNER);
    const record = store.sessions.get(sha256Hex(token))!;
    expect(Date.parse(record.lastSeenAt)).toBe(now());
    expect(Date.parse(record.expiresAt)).toBeGreaterThan(now() + 30 * 60_000);
    expect(Date.parse(record.absoluteExpiresAt)).toBe(now() + 24 * 60 * 60_000); // never moved
  });

});
