import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { DEFAULT_SECURITY_SETTINGS, type SecuritySettings } from '@/core/authentication';
import { createMysqlConnection, readMysqlConfig } from './connection';
import { createMysqlUserRepository } from './userRepository';
import {
  createMysqlAuthenticationRepository,
  createMysqlRegistration,
  createMysqlSecuritySettingsRepository,
  createMysqlSecurityTokenRepository,
  createMysqlSessionRepository,
} from './authenticationRepository';
import { FakeMailSender } from '../memory/authenticationStore';
import { generateOpaqueToken, sha256Hex, hashPassword } from '../../authentication/security';
import { bootstrapAdmin, login, register, verifyEmail } from '../../authentication/service';
import type { AuthDeps } from '../../authentication/service';

/**
 * Integration suite of the AUTHENTICATION adapters against the REAL local MySQL (gated:
 * skipped without the MYSQL_* environment). Dedicated fixtures only (usernames prefixed
 * `u-user-test-`), cleaned in afterAll — no seed, no business data.
 *
 * The transactional guarantees verified here (the memory suite verifies the same
 * contracts without SQL):
 * - the registration composes the user AND its credentials in ONE transaction;
 * - concurrent creations of the same username: exactly one wins (native uniqueness);
 * - the lockout accounting is atomic under concurrency (N parallel failures = exactly N);
 * - the token consumption is atomic (two parallel consumptions, exactly one winner);
 * - the pending tokens are replaced atomically;
 * - `users.last_login` is stamped by the success path;
 * - sessions are revocable individually and per user (the current one preserved).
 */

const configured = !!process.env.MYSQL_USER && !!process.env.MYSQL_DATABASE;
const PREFIX = 'u-user-test-';
const PASSWORD = 'integration-pass-123';

let db: Knex | null = null;
const dbh = (): Knex => (db ??= createMysqlConnection(readMysqlConfig()));

const settings = (): SecuritySettings => ({ ...DEFAULT_SECURITY_SETTINGS, updatedAt: new Date().toISOString() });

const cleanup = async (): Promise<void> => {
  if (!db) return;
  // Children first (FKs RESTRICT), then the socle rows keyed on the fixture prefix.
  await db('sessions')
    .whereIn('user_id', db('users').where('username', 'like', `${PREFIX}%`).select('user_id'))
    .del();
  await db('email_tokens')
    .whereIn('user_id', db('users').where('username', 'like', `${PREFIX}%`).select('user_id'))
    .del();
  await db('password_tokens')
    .whereIn('user_id', db('users').where('username', 'like', `${PREFIX}%`).select('user_id'))
    .del();
  await db('authentication')
    .whereIn('user_id', db('users').where('username', 'like', `${PREFIX}%`).select('user_id'))
    .del();
  await db('users').where('username', 'like', `${PREFIX}%`).del();
};

beforeAll(async () => {
  if (!configured) return;
  dbh();
  await cleanup();
});

afterAll(async () => {
  if (!configured || !db) return;
  await cleanup();
  await db.destroy();
});

describe.skipIf(!configured)('Authentication adapters (real local MySQL)', () => {
  it('exposes the transactional composition with its named FKs (migration 004)', async () => {
    const constraints = await dbh()('information_schema.TABLE_CONSTRAINTS' as never)
      .where('constraint_schema', dbh().client.database())
      .whereIn('table_name', ['authentication', 'sessions', 'email_tokens', 'password_tokens'])
      .where('constraint_type', 'FOREIGN KEY');
    const names = constraints.map((c: { CONSTRAINT_NAME: string }) => c.CONSTRAINT_NAME).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'authentication_user_fk',
        'sessions_user_fk',
        'email_tokens_user_fk',
        'password_tokens_user_fk',
      ])
    );
  });

  it('the registration composes the user AND its credentials in ONE transaction', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}composer`,
        email: `${PREFIX}composer@example.test`,
        firstName: 'Com',
        lastName: 'Pose',
        preferredLanguage: 'fr',
        status: 'pending_verification',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    expect(user.status).toBe('pending_verification');
    const auth = await createMysqlAuthenticationRepository(dbh()).get(user.userId);
    expect(auth?.passwordPhc.startsWith('$argon2id$')).toBe(true);
    expect(auth?.failedAttempts).toBe(0);
  });

  it('two concurrent creations of the same username: exactly one wins, no orphan', async () => {
    const registration = createMysqlRegistration(dbh());
    const attempt = async (suffix: string) =>
      registration.registerAccount({
        user: {
          userId: '',
          username: `${PREFIX}race`,
          email: `${PREFIX}race-${suffix}@example.test`,
          firstName: 'R',
          lastName: 'C',
          preferredLanguage: 'fr',
          status: 'active',
        },
        passwordPhc: await hashPassword(PASSWORD),
        now: Date.now(),
      });
    const results = await Promise.allSettled([attempt('a'), attempt('b')]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1); // exactly one claimant
    const rows = await dbh()('users').where('username', `${PREFIX}race`);
    expect(rows).toHaveLength(1); // no duplicate, no half-created account
    const authRows = await dbh()('authentication').whereIn(
      'user_id',
      dbh()('users').where('username', `${PREFIX}race`).select('user_id')
    );
    expect(authRows).toHaveLength(1); // credentials ALWAYS present (same transaction)
  });

  it('two concurrent bootstrap runs: exactly one administrator, nothing overwritten', async () => {
    const deps = {
      authentication: createMysqlAuthenticationRepository(dbh()),
      settings: createMysqlSecuritySettingsRepository(dbh()),
      registration: createMysqlRegistration(dbh()),
      mail: new FakeMailSender(true),
    };
    const input = {
      username: `${PREFIX}bootstrap`,
      email: `${PREFIX}bootstrap@example.test`,
      password: PASSWORD,
      firstName: 'Boo',
      lastName: 'Trap',
      preferredLanguage: 'fr',
    };
    const results = await Promise.allSettled([bootstrapAdmin(deps, input), bootstrapAdmin(deps, input)]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    const rows = await dbh()('users').where('username', `${PREFIX}bootstrap`);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('active'); // pre-verified, created out-of-band
  });

  it('the lockout accounting is atomic: N parallel failures count exactly N', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}lockout`,
        email: `${PREFIX}lockout@example.test`,
        firstName: 'L',
        lastName: 'K',
        preferredLanguage: 'fr',
        status: 'active',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    const repository = createMysqlAuthenticationRepository(dbh());
    const lockSettings = { ...settings(), lockoutMaxAttempts: 5, lockoutMinutes: 30, lockoutAutoUnlock: true };
    // 8 PARALLEL wrong attempts: the counter must end at exactly the policy value, not a
    // lost-update race.
    const updates = await Promise.all(
      Array.from({ length: 8 }, () => repository.recordFailure(user.userId, lockSettings, Date.now()))
    );
    // The serialized ledger: the 5th failure engages the lock and resets the counter
    // (auto-unlock), the 3 remaining parallel failures count 1, 2, 3 — everything is
    // accounted for, no lost update.
    const final = await repository.get(user.userId);
    expect(final).not.toBeNull();
    expect(updates.every((u) => u.failedAttempts >= 0)).toBe(true);
    // Exactly ONE of the parallel attempts crossed the threshold (the counter reset to
    // zero once, at the engagement — the later records carry the engaged lock onward).
    const engagements = updates.filter((u) => u.failedAttempts === 0);
    expect(engagements).toHaveLength(1);
    expect(final!.lockedUntil).toBeDefined();
    expect(Date.parse(final!.lockedUntil!)).toBeGreaterThan(Date.now());
    expect(final!.failedAttempts).toBe(3); // 8 attempts = 5 consumed by the engagement + 3 after
  });

  it('the success path resets the counter, clears the lock and stamps users.last_login', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}success`,
        email: `${PREFIX}success@example.test`,
        firstName: 'S',
        lastName: 'U',
        preferredLanguage: 'fr',
        status: 'active',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    const repository = createMysqlAuthenticationRepository(dbh());
    const before = (await dbh()('users').where('user_id', user.userId).first('last_login')) as {
      last_login: Date | null;
    };
    await repository.recordSuccess(user.userId, Date.now());
    const after = (await dbh()('users').where('user_id', user.userId).first('last_login')) as { last_login: Date };
    expect(before.last_login).toBeNull();
    expect(after.last_login).not.toBeNull();
    const auth = await repository.get(user.userId);
    expect(auth?.failedAttempts).toBe(0);
    expect(auth?.lockedUntil).toBeUndefined();
  });

  it('the token consumption is atomic: two parallel consumptions, exactly one winner', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}token`,
        email: `${PREFIX}token@example.test`,
        firstName: 'T',
        lastName: 'K',
        preferredLanguage: 'fr',
        status: 'pending_verification',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    const tokens = createMysqlSecurityTokenRepository(dbh());
    const raw = generateOpaqueToken();
    await tokens.createEmailToken({
      tokenHash: sha256Hex(raw),
      userId: user.userId,
      purpose: 'verify',
      now: Date.now(),
      settings: settings(),
    });
    const consumptions = await Promise.all([
      tokens.consumeEmailToken(sha256Hex(raw), Date.now()),
      tokens.consumeEmailToken(sha256Hex(raw), Date.now()),
    ]);
    const winners = consumptions.filter((r) => r !== null);
    expect(winners).toHaveLength(1); // usage unique, exactly one winner
    expect(await tokens.consumeEmailToken(sha256Hex(raw), Date.now())).toBeNull(); // a third fails too
  });

  it('a new demand revokes the previous pending tokens atomically (one demand at a time)', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}pending`,
        email: `${PREFIX}pending@example.test`,
        firstName: 'P',
        lastName: 'D',
        preferredLanguage: 'fr',
        status: 'pending_verification',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    const tokens = createMysqlSecurityTokenRepository(dbh());
    const first = generateOpaqueToken();
    const second = generateOpaqueToken();
    await tokens.createEmailToken({
      tokenHash: sha256Hex(first),
      userId: user.userId,
      purpose: 'verify',
      now: Date.now(),
      settings: settings(),
    });
    await tokens.createEmailToken({
      tokenHash: sha256Hex(second),
      userId: user.userId,
      purpose: 'verify',
      now: Date.now(),
      settings: settings(),
    });
    expect(await tokens.consumeEmailToken(sha256Hex(first), Date.now())).toBeNull(); // revoked
    expect(await tokens.consumeEmailToken(sha256Hex(second), Date.now())).not.toBeNull(); // the fresh one lives
  });

  it('sessions are revocable individually and per user, the current one preserved', async () => {
    const registration = createMysqlRegistration(dbh());
    const user = await registration.registerAccount({
      user: {
        userId: '',
        username: `${PREFIX}session`,
        email: `${PREFIX}session@example.test`,
        firstName: 'S',
        lastName: 'N',
        preferredLanguage: 'fr',
        status: 'active',
      },
      passwordPhc: await hashPassword(PASSWORD),
      now: Date.now(),
    });
    const sessions = createMysqlSessionRepository(dbh());
    const firstHash = sha256Hex(generateOpaqueToken());
    const currentHash = sha256Hex(generateOpaqueToken());
    await sessions.create({
      tokenHash: firstHash,
      userId: user.userId,
      rememberMe: false,
      now: Date.now(),
      settings: settings(),
    });
    await sessions.create({
      tokenHash: currentHash,
      userId: user.userId,
      rememberMe: true,
      now: Date.now(),
      settings: settings(),
    });
    expect(await sessions.revoke(firstHash, Date.now())).toBe(true);
    expect(await sessions.revoke(firstHash, Date.now())).toBe(false); // already revoked
    const revoked = await sessions.revokeAllForUser(user.userId, currentHash, Date.now());
    expect(revoked).toBe(0); // the others were already revoked; the current one is preserved
    const kept = await sessions.findByHash(currentHash);
    expect(kept?.revokedAt).toBeUndefined();
    // Without the exception, everything dies.
    expect(await sessions.revokeAllForUser(user.userId, null, Date.now())).toBe(1);
    expect((await sessions.findByHash(currentHash))?.revokedAt).toBeDefined();
  });

  it('the security settings round-trip (documented defaults when absent)', async () => {
    const repository = createMysqlSecuritySettingsRepository(dbh());
    await dbh()('security_settings').del(); // start from the absent state
    const defaults = await repository.get();
    expect(defaults.sessionInactivityMinutes).toBe(DEFAULT_SECURITY_SETTINGS.sessionInactivityMinutes);
    expect(defaults.lockoutAutoUnlock).toBe(true);
    const saved: SecuritySettings = {
      ...DEFAULT_SECURITY_SETTINGS,
      lockoutMaxAttempts: 3,
      requireDigit: true,
      updatedAt: new Date().toISOString(),
    };
    await repository.save(saved);
    const reloaded = createMysqlSecuritySettingsRepository(dbh());
    expect((await reloaded.get()).lockoutMaxAttempts).toBe(3);
    expect((await reloaded.get()).requireDigit).toBe(true);
    await dbh()('security_settings').del(); // the fixture leaves the table empty again
  });

  it('the whole service flow runs against the real storage (register → verify → login → session)', async () => {
    const deps: AuthDeps = {
      users: createMysqlUserRepository(dbh()),
      authentication: createMysqlAuthenticationRepository(dbh()),
      sessions: createMysqlSessionRepository(dbh()),
      tokens: createMysqlSecurityTokenRepository(dbh()),
      settings: createMysqlSecuritySettingsRepository(dbh()),
      registration: createMysqlRegistration(dbh()),
      mail: new FakeMailSender(),
    };
    const { user } = await register(deps, {
      username: `${PREFIX}flow`,
      email: `${PREFIX}flow@example.test`,
      firstName: 'F',
      lastName: 'W',
      preferredLanguage: 'fr',
      password: PASSWORD,
    });
    expect(user.status).toBe('pending_verification');
    // Refusal before verification (no oracle), success after.
    await expect(login(deps, { username: `${PREFIX}flow`, password: PASSWORD })).rejects.toMatchObject({
      code: 'invalid-credentials',
    });
    // The verification token travels ONLY in the (Fake) mail — the stored value is a hash.
    const rawToken = /verification token: (\S+)/.exec((deps.mail as FakeMailSender).sent[0].body)![1];
    const activated = await verifyEmail(deps, rawToken);
    expect(activated.status).toBe('active');
    const { token, session } = await login(deps, { username: `${PREFIX}flow`, password: PASSWORD });
    expect(session.userId).toBe(user.userId);
    expect((await dbh()('sessions').where('token_hash', sha256Hex(token)).first('user_id'))?.user_id).toBe(user.userId);
  });
});
