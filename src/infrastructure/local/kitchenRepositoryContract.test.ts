import { afterEach, vi } from 'vitest';
import { describeKitchenRepository } from '../contracts/kitchenRepository.contract';
import { createLocalKitchenRepository } from './localRepositories';
import { storage } from './storage';

/**
 * The local storage adapter runs the shared KitchenRepository contract.
 *
 * The unit lane runs under Node without localStorage: a fresh in-memory fake is stubbed
 * per adapter, so every contract test starts from an empty storage (workers are reused
 * across files — isolate: false — hence the unstub in afterEach). The built-in pantry
 * preset is cleared as well, so a fresh scope holds no legacy data at all.
 */
let scopeCounter = 0;

afterEach(() => vi.unstubAllGlobals());

describeKitchenRepository('local storage adapter', () => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => void map.clear(),
  });
  storage.savePreferences({ pantryStaples: [] });
  scopeCounter += 1;
  const scope = `kcontract-${scopeCounter}`;
  return createLocalKitchenRepository(() => scope, {
    now: () => 1_700_000_000_000,
    deviceId: 'dev-contract',
  });
});
