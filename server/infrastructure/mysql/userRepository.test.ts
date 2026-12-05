import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { canTransitionUserStatus, type User } from '@/core/user';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { createMysqlUserRepository } from './userRepository';
import { UserRepositoryError } from '../../user/userRepository';
import { createUser, getProfile, updateProfile } from '../../user/userService';

/**
 * Integration suite of the User repository against the REAL local MySQL (gated: skipped
 * without the MYSQL_* environment, like every socle suite). Dedicated test fixtures only
 * (ids prefixed `u-user-test-`), cleaned in afterAll — no seed, no business data.
 */

const configured = !!process.env.MYSQL_USER && !!process.env.MYSQL_DATABASE;
const PREFIX = 'u-user-test-';

interface FixtureInput {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  preferredLanguage: string;
}

const ALICE: FixtureInput = {
  username: 'u-user-test-alice',
  email: 'u-user-test-alice@example.test',
  firstName: 'Alice',
  lastName: 'Test',
  preferredLanguage: 'fr',
};
const BOB: FixtureInput = {
  username: 'u-user-test-bob',
  email: 'u-user-test-bob@example.test',
  firstName: 'Bob',
  lastName: 'Test',
  preferredLanguage: 'ar',
};
const CAROL: FixtureInput = {
  username: 'u-user-test-carol',
  email: 'u-user-test-carol@example.test',
  firstName: 'Carol',
  lastName: 'Test',
  preferredLanguage: 'fr',
};
const DAVE = {
  username: '  U-USER-TEST-DAVE ',
  email: ' Dave@Test.EXAMPLE ',
  firstName: '  Dave ',
  lastName: 'Test',
  preferredLanguage: 'fr',
};

// Lazy connection: the gated suite must load (and skip) cleanly without MYSQL_* env.
let db: Knex | null = null;
const dbh = (): Knex => (db ??= createMysqlConnection(readMysqlConfig()));
const repo = () => createMysqlUserRepository(dbh());
let created: string[] = [];

const seed = async (input: FixtureInput): Promise<User> => {
  // Find-or-create: several tests share one fixture inside the same run.
  const existing = await repo().findByUsername(input.username);
  if (existing) return existing;
  const user = await repo().create({ ...input, status: 'active' });
  created.push(user.userId);
  return user;
};

const seedViaService = async (input: typeof DAVE): Promise<User> => {
  // An explicit fixture id (the service keeps it when provided) so the cleanup covers it.
  const user = await createUser(repo(), { ...input, status: 'active', userId: 'u-user-test-dave' });
  created.push(user.userId);
  return user;
};

const cleanup = async (): Promise<void> => {
  if (!db) return;
  const trx = await db.transaction();
  try {
    // The generated ids carry no fixture prefix: the cleanup keys on the usernames
    // (always prefixed) AND the explicit fixture ids, either way.
    await trx('users').where('username', 'like', `${PREFIX}%`).orWhere('user_id', 'like', `${PREFIX}%`).del();
    await trx.commit();
  } catch (error) {
    await trx.rollback();
    throw error;
  }
};

beforeAll(async () => {
  if (!configured) return;
  dbh(); // force the lazy connection: the cleanup must really run
  await cleanup();
  created = [];
});

afterAll(async () => {
  if (!configured || !db) return;
  await cleanup();
  await db.destroy();
});

describe.skipIf(!configured)('User repository (real local MySQL)', () => {
  it('creates, reads and finds a user — id generator format preserved (u-…)', async () => {
    const user = await seed(ALICE);
    expect(user.userId).toMatch(/^u-[0-9a-z]+-[0-9a-z]+$/);
    expect(user.username).toBe('u-user-test-alice');
    expect(user.email).toBe('u-user-test-alice@example.test');
    expect(user.displayName).toBe('Alice Test');
    expect(user.status).toBe('active');
    expect(user.createdAt).toBeTruthy();
    expect(user.updatedAt).toBeTruthy();

    expect(await repo().get(user.userId)).toEqual(user);
    expect(await repo().get('u-user-test-unknown')).toBeNull();
    expect(await repo().findByUsername('  U-USER-TEST-ALICE ')).toEqual(user); // lookups normalize
    expect(await repo().findByEmail(' U-USER-TEST-ALICE@EXAMPLE.TEST ')).toEqual(user);
  });

  it('enforces username uniqueness with a stable code (races included)', async () => {
    await seed(BOB);
    await expect(repo().create({ ...BOB, email: 'u-user-test-other@example.test' })).rejects.toMatchObject({
      code: 'username-taken',
    });
  });

  it('enforces e-mail uniqueness with a stable code', async () => {
    await seed(ALICE);
    await expect(repo().create({ ...ALICE, username: 'u-user-test-erin', email: ALICE.email })).rejects.toMatchObject({
      code: 'email-taken',
    });
  });

  it('normalizes mixed-case spellings at every write (A-3), stored lowercase', async () => {
    const user = await repo().create({
      ...ALICE,
      username: 'U-USER-TEST-FAYE',
      email: '  U-USER-TEST-FAYE@EXAMPLE.TEST ',
      status: 'active',
    });
    created.push(user.userId);
    expect(user.username).toBe('u-user-test-faye');
    expect(user.email).toBe('u-user-test-faye@example.test');
  });

  it('refuses shapes that stay invalid after normalization', async () => {
    await expect(
      repo().create({ ...ALICE, username: '.baduser', email: 'u-user-test-x@example.test' })
    ).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(repo().create({ ...ALICE, username: 'u-user-test-x', email: 'not-an-email' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(repo().create({ ...ALICE, firstName: '  ' })).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(repo().create({ ...ALICE, preferredLanguage: 'de' })).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('replaces the profile state-final and re-derives the display name', async () => {
    const user = await seed(BOB);
    const updated = await repo().updateProfile(user.userId, {
      firstName: 'Robert',
      phone: '+216 20 123 456',
      preferredLanguage: 'derja',
    });
    expect(updated).toMatchObject({
      firstName: 'Robert',
      lastName: 'Test',
      displayName: 'Robert Test',
      phone: '+21620123456',
      preferredLanguage: 'derja',
    });
    expect(updated!.updatedAt >= updated!.createdAt).toBe(true);

    const cleared = await repo().updateProfile(user.userId, { phone: null });
    expect(cleared!.phone).toBeUndefined();

    // A partial patch keeps the untouched fields (state-final per provided field)
    const partial = await repo().updateProfile(user.userId, { preferredLanguage: 'ar' });
    expect(partial!.firstName).toBe('Robert');
    expect(partial!.preferredLanguage).toBe('ar');

    expect(await repo().updateProfile('u-user-test-unknown', { firstName: 'X' })).toBeNull();
    await expect(repo().updateProfile(user.userId, { firstName: '   ' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
  });

  it('the database CHECKs really refuse invalid states and shapes (raw update)', async () => {
    const user = await seed(ALICE);
    await expect(dbh()('users').where({ user_id: user.userId }).update({ status: 'flying' })).rejects.toMatchObject({
      errno: 3819,
    });
    await expect(
      dbh()('users').where({ user_id: user.userId }).update({ username: 'UPPER.user' })
    ).rejects.toMatchObject({ errno: 3819 });
    await expect(
      dbh()('users').where({ user_id: user.userId }).update({ username: '.lower.user' })
    ).rejects.toMatchObject({ errno: 3819 });
    await expect(
      dbh()('users').where({ user_id: user.userId }).update({ email: 'not-an-email' })
    ).rejects.toMatchObject({ errno: 3819 });
  });

  it('two concurrent creations of the same username — exactly one account', async () => {
    const results = await Promise.allSettled([
      seed(CAROL),
      repo().create({ ...CAROL, email: 'u-user-test-carol2@example.test' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(UserRepositoryError);
    expect(reason.code).toBe('username-taken');
    const rows = await dbh()('users').where({ username: CAROL.username });
    expect(rows).toHaveLength(1);
  });

  it('the stock FK is untouched: stock_entries_user_fk still references users (structure)', async () => {
    const rows = await dbh().raw(
      'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS' +
        " WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_entries'" +
        " AND CONSTRAINT_NAME = 'stock_entries_user_fk'"
    );
    expect(rows[0]).toHaveLength(1);
  });

  it('the socle state machine agrees with the stored states (no status drift)', () => {
    expect(canTransitionUserStatus('pending_verification', 'active')).toBe(true);
    expect(canTransitionUserStatus('deleted', 'active')).toBe(true);
    expect(canTransitionUserStatus('active', 'pending_verification')).toBe(false);
  });
});

describe.skipIf(!configured)('User services over the real adapter', () => {
  it('createUser normalizes and derives, updateProfile validates before writing', async () => {
    const user = await seedViaService(DAVE);
    expect(user.username).toBe('u-user-test-dave');
    expect(user.email).toBe('dave@test.example');
    expect(user.displayName).toBe('Dave Test');

    const updated = await updateProfile(repo(), user.userId, { lastName: 'Builder' });
    expect(updated!.displayName).toBe('Dave Builder');

    await expect(updateProfile(repo(), user.userId, { preferredLanguage: 'de' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(updateProfile(repo(), user.userId, { phone: 'not-a-phone' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(await getProfile(repo(), 'u-user-test-unknown')).toBeNull();
  });

  // The SAME directory semantics as the memory reference (audit F-1/F-2): a literal,
  // case-insensitive substring match — `%` and `_` in the term are escaped, the
  // LOWER()-alignment makes the SQL behave exactly like the memory scan.
  it('the search matches literally: % and _ are never wildcards, lowercase-insensitive (F-1/F-2)', async () => {
    const wildA = await seed({
      username: 'u-user-test-wilda',
      email: 'u-user-test-wilda@example.test',
      firstName: 'Fifty%Off',
      lastName: 'Under_score',
      preferredLanguage: 'fr',
    });
    const wildB = await seed({
      username: 'u-user-test-wildb',
      email: 'u-user-test-wildb@example.test',
      firstName: 'FiftyCents',
      lastName: 'Plain',
      preferredLanguage: 'ar',
    });
    // A bare `%` matches only the account whose name really contains one — the old
    // wildcard bug answered every row of the directory.
    const pct = await repo().pageUsers({ search: '%', after: null, limit: 10 });
    expect(pct.items.map((u) => u.userId)).toEqual([wildA.userId]);
    expect(pct.total).toBe(1);
    // `_` is a literal underscore too ('Under_score' contains 'r_s', 'Plain' does not).
    const under = await repo().pageUsers({ search: 'r_s', after: null, limit: 10 });
    expect(under.items.map((u) => u.userId)).toEqual([wildA.userId]);
    // Case-insensitive on every field (display name included), literal `%` inside.
    const mixed = await repo().pageUsers({ search: 'FIFTY%OFF', after: null, limit: 10 });
    expect(mixed.items.map((u) => u.userId)).toEqual([wildA.userId]);
    // The sibling without wildcards stays reachable (the escape does not break the scan).
    const plain = await repo().pageUsers({ search: 'FiftyCents', after: null, limit: 10 });
    expect(plain.items.map((u) => u.userId)).toEqual([wildB.userId]);
  });
});
