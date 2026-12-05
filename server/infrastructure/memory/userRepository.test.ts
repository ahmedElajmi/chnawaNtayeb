import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@/core/user';
import { createMemoryUserRepository, createMemoryUserStore } from './userRepository';
import { UserRepositoryError } from '../../user/userRepository';
import { createUser, getProfile, updateProfile } from '../../user/userService';

/**
 * Contract tests of the User repository on the MEMORY adapter — the reference behavior
 * every persistence adapter must reproduce. Runs everywhere (no MySQL needed).
 */

const ALICE = {
  username: 'Alice.Co',
  email: '  Alice@Example.TEST ',
  firstName: 'Alice',
  lastName: 'Co',
  preferredLanguage: 'fr',
};
const BOB = {
  username: 'bob',
  email: 'bob@example.test',
  firstName: 'Bob',
  lastName: 'Test',
  preferredLanguage: 'ar',
};

let store = createMemoryUserStore();
let repo = createMemoryUserRepository(store);
let created: string[] = [];

const seed = async (input: typeof ALICE): Promise<User> => {
  const user = await createUser(repo, { ...input, status: 'active' });
  created.push(user.userId);
  return user;
};

beforeEach(() => {
  store = createMemoryUserStore();
  repo = createMemoryUserRepository(store);
  created = [];
});

afterEach(() => {
  for (const id of created) store.users.delete(id);
  created = [];
});

describe('User repository contract (memory reference)', () => {
  it('normalizes at creation and derives the display name', async () => {
    const user = await seed(ALICE);
    expect(user.username).toBe('alice.co');
    expect(user.email).toBe('alice@example.test');
    expect(user.displayName).toBe('Alice Co');
    expect(user.status).toBe('active');
    expect(user.createdAt).toBe(user.updatedAt);
  });

  it('generates the project id format when none is supplied', async () => {
    const user = await repo.create({ ...BOB });
    expect(user.userId).toMatch(/^u-mem-/);
  });

  it('keeps an explicit id (bootstrap, tests)', async () => {
    const user = await repo.create({ ...BOB, userId: 'u-mem-fixed' });
    expect(user.userId).toBe('u-mem-fixed');
  });

  it('finds by username and e-mail through any spelling', async () => {
    const user = await seed(ALICE);
    expect(await repo.findByUsername('ALICE.CO')).toEqual(user);
    expect(await repo.findByEmail('alice@example.test')).toEqual(user);
    expect(await repo.findByUsername('nobody')).toBeNull();
    expect(await repo.get('u-mem-nothing')).toBeNull();
  });

  it('refuses duplicates with stable codes', async () => {
    await seed(ALICE);
    await seed(BOB);
    await expect(repo.create({ ...ALICE, username: 'other-user' })).rejects.toMatchObject({
      code: 'email-taken',
    });
    await expect(repo.create({ ...BOB, email: 'other@example.test' })).rejects.toMatchObject({
      code: 'username-taken',
    });
  });

  it('normalizes mixed-case spellings at every write (A-3)', async () => {
    const user = await repo.create({ ...BOB, username: 'Bob.Co', email: 'BOB@EXAMPLE.TEST' });
    expect(user.username).toBe('bob.co');
    expect(user.email).toBe('bob@example.test');
  });

  it('refuses invalid shapes with invalid-input', async () => {
    await expect(repo.create({ ...BOB, email: 'nope' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(repo.create({ ...BOB, preferredLanguage: 'de' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(repo.create({ ...BOB, username: '.dot', email: 'x@y.co' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
  });

  it('updates the profile state-final and re-derives the display name', async () => {
    const user = await seed(ALICE);
    const updated = await updateProfile(repo, user.userId, { lastName: 'Second', phone: '+21620123456' });
    expect(updated!.displayName).toBe('Alice Second');
    expect(updated!.phone).toBe('+21620123456');
    expect(updated!.updatedAt >= user.updatedAt).toBe(true);

    const cleared = await updateProfile(repo, user.userId, { phone: null });
    expect(cleared!.phone).toBeUndefined();

    await expect(updateProfile(repo, user.userId, { firstName: ' ' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(updateProfile(repo, user.userId, { preferredLanguage: 'de' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(updateProfile(repo, user.userId, { phone: 'nope' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(await updateProfile(repo, 'u-mem-nothing', { firstName: 'X' })).toBeNull();
  });

  it('the services run the same contract (creation, read, update)', async () => {
    const user = await seed(BOB);
    expect(await getProfile(repo, user.userId)).toEqual(user);
    const renamed = await updateProfile(repo, user.userId, { firstName: 'Robert' });
    expect(renamed!.displayName).toBe('Robert Test');
  });

  it('uniqueness errors are the port type (stable codes for the HTTP layer)', async () => {
    await seed(ALICE);
    const error = await repo.create({ ...BOB, email: ALICE.email }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UserRepositoryError);
    expect((error as UserRepositoryError).code).toBe('email-taken');
  });

  // The directory search is a LITERAL case-insensitive substring match (audit F-1/F-2):
  // `%` and `_` in the term match themselves, never act as wildcards.
  it('the search matches literally: % and _ are never wildcards, lowercase-insensitive (F-1/F-2)', async () => {
    const wildA = await seed({
      username: 'wild.percent',
      email: 'wild.percent@example.test',
      firstName: 'Fifty%Off',
      lastName: 'Under_score',
      preferredLanguage: 'fr',
    });
    const wildB = await seed({
      username: 'wild.plain',
      email: 'wild.plain@example.test',
      firstName: 'FiftyCents',
      lastName: 'Plain',
      preferredLanguage: 'ar',
    });
    // A bare `%` matches only the account whose name really contains one — the old
    // wildcard bug answered every row of the directory.
    const pct = await repo.pageUsers({ search: '%', after: null, limit: 10 });
    expect(pct.items.map((u) => u.userId)).toEqual([wildA.userId]);
    expect(pct.total).toBe(1);
    // `_` is a literal underscore too ('Under_score' contains 'r_s', 'Plain' does not).
    const under = await repo.pageUsers({ search: 'r_s', after: null, limit: 10 });
    expect(under.items.map((u) => u.userId)).toEqual([wildA.userId]);
    // Case-insensitive on every field (display name included), literal `%` inside.
    const mixed = await repo.pageUsers({ search: 'FIFTY%OFF', after: null, limit: 10 });
    expect(mixed.items.map((u) => u.userId)).toEqual([wildA.userId]);
    // The sibling without wildcards stays reachable (the escape does not break the scan).
    const plain = await repo.pageUsers({ search: 'FiftyCents', after: null, limit: 10 });
    expect(plain.items.map((u) => u.userId)).toEqual([wildB.userId]);
  });
});
