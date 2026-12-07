import { describe, expect, it, vi } from 'vitest';
import { runSensitive, setStepUpInterpreter, type StepUpInterpreter } from './stepUpRun';

const refused = { ok: false, error: 'err:step-up-required' };
const refusedOther = { ok: false, error: 'err:write-refused' };
const written = { ok: true };

describe('runSensitive (Lot 3: the assisted continuation, framework-free)', () => {
  it('without an interpreter the attempt runs once — the refusal is returned untouched', async () => {
    const attempt = vi.fn().mockResolvedValue(refused);
    expect(await runSensitive(attempt)).toEqual(refused);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('a non-step-up refusal never reaches the interpreter', async () => {
    setStepUpInterpreter({ requestProofThen: vi.fn().mockResolvedValue(written) });
    try {
      const attempt = vi.fn().mockResolvedValue(refusedOther);
      expect(await runSensitive(attempt)).toEqual(refusedOther);
      expect(attempt).toHaveBeenCalledTimes(1);
    } finally {
      setStepUpInterpreter(null);
    }
  });

  it('after an interpreter-approved relaunch the FRESH attempt decides', async () => {
    const attempt = vi
      .fn<() => Promise<typeof refused>>()
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(written as typeof refused);
    const interpreter = {
      requestProofThen: async (pending: () => Promise<typeof refused>) => pending(),
    } as unknown as StepUpInterpreter;
    setStepUpInterpreter(interpreter);
    try {
      expect(await runSensitive(attempt)).toEqual(written);
      expect(attempt).toHaveBeenCalledTimes(2); // the interrupted write + the explicit relaunch
    } finally {
      setStepUpInterpreter(null);
    }
  });

  it('an abandoned proof (null) keeps the original refusal — no replay, no loop', async () => {
    setStepUpInterpreter({ requestProofThen: vi.fn().mockResolvedValue(null) });
    try {
      const attempt = vi.fn().mockResolvedValue(refused);
      expect(await runSensitive(attempt)).toEqual(refused);
      expect(attempt).toHaveBeenCalledTimes(1);
    } finally {
      setStepUpInterpreter(null);
    }
  });

  it('a retried attempt refused AGAIN is returned as a plain error (exactly one assisted retry)', async () => {
    const attempt = vi.fn().mockResolvedValue(refused);
    setStepUpInterpreter({
      requestProofThen: (async (pending: () => Promise<typeof refused>) =>
        pending()) as unknown as StepUpInterpreter['requestProofThen'],
    });
    try {
      expect(await runSensitive(attempt)).toEqual(refused);
      expect(attempt).toHaveBeenCalledTimes(2);
    } finally {
      setStepUpInterpreter(null);
    }
  });
});
