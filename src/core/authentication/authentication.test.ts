import { describe, expect, it } from 'vitest';
import {
  computeSessionWindow,
  refreshedExpiry,
  sessionInvalidReason,
  tokenExpired,
  DEFAULT_SECURITY_SETTINGS,
} from './index';

const S = DEFAULT_SECURITY_SETTINGS;
const T0 = Date.parse('2026-12-03T12:00:00.000Z');

describe('session windows (U2 pure rules)', () => {
  it('computes idle and absolute as DISTINCT mechanisms', () => {
    const w = computeSessionWindow(T0, false, S);
    expect(w.expiresAt).toBe('2026-12-03T13:00:00.000Z'); // idle = 60 min
    expect(w.absoluteExpiresAt).toBe('2026-12-04T12:00:00.000Z'); // absolute = 24 h
  });

  it('remember-me extends BOTH windows to the remember duration — bounded, never unlimited', () => {
    const w = computeSessionWindow(T0, true, S);
    expect(w.expiresAt).toBe('2027-01-02T12:00:00.000Z'); // idle = 30 d
    expect(w.absoluteExpiresAt).toBe('2027-01-02T12:00:00.000Z'); // absolute = 30 d
  });

  it('remember-me extends BOTH windows to the remember duration, never unlimited', () => {
    const w = computeSessionWindow(T0, true, S);
    expect(w.absoluteExpiresAt).toBe('2027-01-02T12:00:00.000Z'); // bounded by its own absolute
  });

  it('a misconfigured idle window longer than the absolute is clamped to the absolute', () => {
    const misconfigured = { ...S, sessionInactivityMinutes: 48 * 60, sessionAbsoluteHours: 2 };
    const w = computeSessionWindow(T0, false, misconfigured);
    expect(w.expiresAt).toBe('2026-12-03T14:00:00.000Z'); // idle clamped to the absolute
    expect(w.absoluteExpiresAt).toBe('2026-12-03T14:00:00.000Z');
  });

  it('activity refreshes the idle expiry, never past the absolute', () => {
    const w = computeSessionWindow(T0, false, S);
    const afterActivity = refreshedExpiry(
      T0 + 30 * 60_000,
      { rememberMe: false, absoluteExpiresAt: w.absoluteExpiresAt },
      S
    );
    expect(afterActivity).toBe('2026-12-03T13:30:00.000Z'); // 30 min + new idle window
    const nearAbsolute = refreshedExpiry(
      Date.parse(w.absoluteExpiresAt) - 5 * 60_000,
      { rememberMe: false, absoluteExpiresAt: w.absoluteExpiresAt },
      S
    );
    expect(nearAbsolute).toBe(w.absoluteExpiresAt); // clamped
  });

  it('reports every invalidity reason distinctly (internal check only)', () => {
    const base = {
      revokedAt: undefined,
      expiresAt: '2026-12-03T13:00:00.000Z',
      absoluteExpiresAt: '2026-12-04T12:00:00.000Z',
    };
    expect(sessionInvalidReason(base, T0)).toBeNull();
    expect(sessionInvalidReason({ ...base, revokedAt: '2026-12-03T11:00:00.000Z' }, T0)).toBe('revoked');
    expect(sessionInvalidReason(base, T0 + 61 * 60_000)).toBe('idle-expired');
    expect(sessionInvalidReason(base, Date.parse(base.absoluteExpiresAt) + 1)).toBe('absolute-expired');
  });

  it('checks token TTLs', () => {
    expect(tokenExpired('2026-12-03T13:00:00.000Z', T0 + 61 * 60_000)).toBe(true);
    expect(tokenExpired('2026-12-03T13:00:00.000Z', T0)).toBe(false);
  });
});
