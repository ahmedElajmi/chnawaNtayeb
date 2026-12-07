import { describe, expect, it } from 'vitest';
import { DEFAULT_STEP_UP_TTL_SECONDS, readStepUpTtlSeconds } from './config';

describe('readStepUpTtlSeconds (Lot 3: the step-up window is a deployment setting)', () => {
  it('absent → the documented initial value (3600 s), never a silent other duration', () => {
    expect(readStepUpTtlSeconds({})).toBe(DEFAULT_STEP_UP_TTL_SECONDS);
    expect(readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '' })).toBe(DEFAULT_STEP_UP_TTL_SECONDS);
    expect(readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '   ' })).toBe(DEFAULT_STEP_UP_TTL_SECONDS);
    expect(DEFAULT_STEP_UP_TTL_SECONDS).toBe(3600);
  });

  it('a whole number of seconds parses strictly', () => {
    expect(readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '900' })).toBe(900);
    expect(readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: ' 3600 ' })).toBe(3600);
    expect(readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '86400' })).toBe(86400);
  });

  it('an invalid value refuses the startup (no guess, no fallback)', () => {
    expect(() => readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: 'nan' })).toThrow(/whole number/);
    expect(() => readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '3600.5' })).toThrow(/whole number/);
    expect(() => readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '-1' })).toThrow(/whole number|at least/);
    expect(() => readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '59' })).toThrow(/at least 60/);
    expect(() => readStepUpTtlSeconds({ STEP_UP_TTL_SECONDS: '86401' })).toThrow(/at most 24 hours/);
  });
});
