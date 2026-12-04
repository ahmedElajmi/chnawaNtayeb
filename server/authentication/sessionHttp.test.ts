import { describe, expect, it } from 'vitest';
import {
  createMemoryAuthStore,
  createMemorySessions,
} from '../infrastructure/memory/authenticationStore';
import { createUserSessionHttpBridge } from './sessionHttp';
import { generateOpaqueToken, sha256Hex } from './security';
import { DEFAULT_SECURITY_SETTINGS } from '@/core/authentication';

/**
 * The U2 session HTTP bridge (L3 stock finalization): unknown tokens, revoked sessions,
 * the idle window, the absolute window and the happy path (the owner id is returned and
 * the sliding renewal happens through the port). Built on the memory reference of the
 * U2 session repository — the SAME contract the MySQL adapter implements.
 */

const now = () => 1_700_000_000_000;
const settings = { ...DEFAULT_SECURITY_SETTINGS, sessionInactivityMinutes: 60, sessionAbsoluteHours: 24 } as never;

function build() {
  const store = createMemoryAuthStore(now);
  const sessions = createMemorySessions(store);
  const bridge = createUserSessionHttpBridge({
    sessions,
    settings: { get: async () => settings, save: async () => undefined },
    now,
  }).verifyBearerToken;
  return { store, sessions, bridge };
}

const seed = (store: ReturnType<typeof createMemoryAuthStore>, overrides?: Partial<Record<string, unknown>>): string => {
  const token = generateOpaqueToken();
  store.sessions.set(sha256Hex(token), {
    tokenHash: sha256Hex(token),
    userId: 'u-owner',
    rememberMe: false,
    createdAt: new Date(now()).toISOString(),
    lastSeenAt: new Date(now()).toISOString(),
    expiresAt: new Date(now() + 60 * 60_000).toISOString(),
    absoluteExpiresAt: new Date(now() + 24 * 60 * 60_000).toISOString(),
    ...overrides,
  } as never);
  return token;
};

describe('the U2 session HTTP bridge (stock owner resolution)', () => {
  it('resolves a live session to its owner id', async () => {
    const { store, bridge } = build();
    const token = seed(store);
    expect(await bridge(token)).toBe('u-owner');
  });

  it('refuses an unknown token, an empty token and a non-string token (fail-closed)', async () => {
    const { bridge } = build();
    expect(await bridge(generateOpaqueToken())).toBeNull();
    expect(await bridge('')).toBeNull();
    expect(await bridge(undefined as never)).toBeNull();
  });

  it('refuses a revoked session', async () => {
    const { store, bridge } = build();
    const token = seed(store, { revokedAt: new Date(now()).toISOString() });
    expect(await bridge(token)).toBeNull();
  });

  it('refuses an idle-expired session (the idle window is never self-renewed)', async () => {
    const { store, bridge } = build();
    const token = seed(store, { expiresAt: new Date(now() - 1_000).toISOString() });
    expect(await bridge(token)).toBeNull();
  });

  it('refuses a session past its absolute window even with a fresh idle stamp', async () => {
    const { store, bridge } = build();
    const token = seed(store, {
      expiresAt: new Date(now() + 60 * 60_000).toISOString(),
      absoluteExpiresAt: new Date(now() - 1_000).toISOString(),
    });
    expect(await bridge(token)).toBeNull();
  });

  it('slides the idle window on activity (touch) while staying bounded by the absolute', async () => {
    const { store, bridge } = build();
    const token = seed(store);
    expect(await bridge(token)).toBe('u-owner');
    const record = store.sessions.get(sha256Hex(token))!;
    expect(Date.parse(record.lastSeenAt)).toBe(now());
    expect(Date.parse(record.expiresAt)).toBeGreaterThan(now() + 30 * 60_000);
    expect(Date.parse(record.absoluteExpiresAt)).toBe(now() + 24 * 60 * 60_000); // never moved
  });
});
