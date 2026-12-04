/**
 * The user id generator: the SAME format the project already uses for accounts
 * (`server/auth/users.ts`): `u-<base36 ms>-<random base36>`. Kept in one place so the
 * Authentication inscription (U2) and every future caller never diverge. The randomness
 * is injectable for the deterministic tests.
 */

export function newUserId(now: number = Date.now(), random: () => number = Math.random): string {
  const suffixLength = 10;
  let suffix = '';
  for (let i = 0; i < suffixLength; i += 1) suffix += Math.floor(random() * 36).toString(36);
  return `u-${now.toString(36)}-${suffix}`;
}
