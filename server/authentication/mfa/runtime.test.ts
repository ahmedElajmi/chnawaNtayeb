import { describe, expect, it } from 'vitest';
import { bindMfaRuntime } from './runtime';
import { DEFAULT_MFA_POLICY, type MfaServiceDeps } from './ports';
import { createMemoryMfaRepository } from '../../infrastructure/memory/mfaRepository';

describe('bindMfaRuntime policy composition (Lot 3: the deployment composes the window)', () => {
  it('an explicitly bound world is returned untouched (never a second runtime)', () => {
    const injected: MfaServiceDeps = {
      repository: createMemoryMfaRepository(),
      key: Buffer.alloc(32).fill(7),
      privilegedOf: async () => true,
      issuer: 'test',
    };
    const deps = bindMfaRuntime({ mfa: injected }, { key: null });
    expect(deps).toBe(injected);
  });

  it('without an explicit policy the service composes the DEFAULT policy', () => {
    const deps = bindMfaRuntime(
      { mfaRepository: createMemoryMfaRepository(), privilegedOf: async () => true },
      { key: Buffer.alloc(32).fill(1) }
    );
    expect(deps).not.toBeNull();
    expect(deps?.policy).toEqual(DEFAULT_MFA_POLICY);
    expect(deps?.policy?.stepUpTtlMs).toBe(15 * 60_000);
  });

  it('a deployment policy override rides the world (production: stepUpTtlMs=3600s)', () => {
    const deps = bindMfaRuntime(
      { mfaRepository: createMemoryMfaRepository(), privilegedOf: async () => true },
      { key: Buffer.alloc(32).fill(1), policy: { stepUpTtlMs: 3600_000 } }
    );
    expect(deps?.policy?.stepUpTtlMs).toBe(3600_000);
    // every other default passes through unchanged (no duplicated configuration)
    expect(deps?.policy?.digits).toBe(DEFAULT_MFA_POLICY.digits);
    expect(deps?.policy?.challengeMaxFailures).toBe(DEFAULT_MFA_POLICY.challengeMaxFailures);
  });

  it('the composed window decides the proof age-out end-to-end', async () => {
    let now = 1_000_000;
    const deps = bindMfaRuntime(
      { mfaRepository: createMemoryMfaRepository(), privilegedOf: async () => false },
      { key: Buffer.alloc(32).fill(1), policy: { stepUpTtlMs: 60_000 } }
    );
    expect(deps).not.toBeNull();
    deps!.now = () => now; // the ONE clock the service reads (R-4 contract)
    const { recordStepUp, hasRecentStepUp } = await import('./service');
    await recordStepUp(deps!, 'u-ttl', 'hash-a');
    now += 59_000;
    expect(await hasRecentStepUp(deps!, 'hash-a', now)).toBe(true);
    now += 2_000; // past the composed 60 s window (the 15-min default would still accept)
    expect(await hasRecentStepUp(deps!, 'hash-a', now)).toBe(false);
  });
});
