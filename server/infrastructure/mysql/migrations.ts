import type { Knex } from 'knex';

/**
 * Migration runner of the socle Stock (Étape A). Ordered, once-per-id migrations,
 * journalized in `schema_migrations` (id + UTC instant) — a re-run applies only the
 * pending ones and is always idempotent.
 *
 * MySQL caveat, documented by convention: most DDL statements (CREATE TABLE, ALTER
 * TABLE) cause an implicit commit, so a migration cannot rely on transactional DDL.
 * Each migration is therefore written to be safely re-runnable after a failed attempt
 * (IF NOT EXISTS / guarded ALTERs), and its journal entry is written only after the
 * migration completed.
 *
 * This file is the ONLY place that executes schema changes; nothing domain-specific
 * lives here (the socle schema migrations land with Étape B, after the referential
 * model is validated).
 */

export interface Migration {
  /** Stable, ordered, never re-used id (e.g. '001_stock_entries'). */
  id: string;
  up: (db: Knex) => Promise<void>;
}

/** The migration journal — runner-owned, never a domain table. */
const JOURNAL = 'schema_migrations';

async function ensureJournal(db: Knex): Promise<void> {
  await db.schema.hasTable(JOURNAL).then((exists) => {
    if (exists) return undefined;
    return db.schema.createTable(JOURNAL, (t) => {
      t.string('id', 64).primary();
      t.datetime('applied_at', { precision: 3 }).notNullable();
    });
  });
}

/** The runner lock is per DATABASE (see the runner's header note) — identical runners on
 *  two scratch databases never block each other; two runners on the SAME base always do. */
const migrationLockName = (db: Knex): string => `socle_stock_migrations:${String(db.client.database() ?? '')}`;

/**
 * Applies every pending migration in order; returns the ids applied by THIS run
 * (empty = everything was already applied). A failed migration stops the run with
 * its error — the journal does not record it, so the next run retries it.
 *
 * A named MySQL lock (GET_LOCK) serializes concurrent runners DELIBERATELY PER DATABASE
 * (GO L1: two test workers run migrations on their own scratch databases in parallel —
 * a shared lock name would serialize every worker of the campaign and starve the 30 s
 * wait under load; one lock name per DATABASE() keeps the guarantee where it belongs:
 * two runners against the SAME base still serialize, a latecomer waits and reads the
 * journal already up to date and applies nothing).
 */
export async function runMigrations(db: Knex, migrations: readonly Migration[]): Promise<string[]> {
  await ensureJournal(db);
  await db.raw('SELECT GET_LOCK(?, 30) AS acquired', [migrationLockName(db)]);
  try {
    const applied = new Set((await db(JOURNAL).select('id')).map((row: { id: string }) => row.id as string));
    const appliedNow: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.id)) continue;
      if (appliedNow.includes(migration.id)) continue; // never twice within one run
      await migration.up(db);
      await db(JOURNAL).insert({ id: migration.id, applied_at: new Date() });
      appliedNow.push(migration.id);
    }
    return appliedNow;
  } finally {
    await db.raw('SELECT RELEASE_LOCK(?)', [migrationLockName(db)]);
  }
}

/** Referential id bounds (Étape B, option A — see the evolution doc § 12 ter): the FK
 *  columns and their targets share the same VARCHAR sizes. `users`/`ingredients` take the
 *  generous 64 (uid ≈ 22 chars, `ing_*` ≤ 25, `ING_<20 digits>` = 24); `units` is the
 *  exact registry bound (`UNT_` + 20 digits = 24). */
const REFERENTIAL_ID = { user: 64, ingredient: 64, unit: 24 } as const;

/** The ordered migrations of the socle.
 *
 *  001 — referential tables, DEFINITIVE and minimal (arbitrage option A, § 12 ter f): one
 *        PK per table, the key the socle references, no business column. Future domain
 *        rebuilds enrich their own table with ADD COLUMN, never by replacement. They stay
 *        EMPTY here: no seed, no import (a GO distinct populates them).
 *  002 — `stock_entries`, the current stock state (SOC-1…SOC-7): one row per (user,
 *        ingredient), quantity NULL ⇔ unit_id NULL, quantity strictly positive, FKs
 *        RESTRICT on the three referentials, DATETIME(3) UTC timestamps (§ 12 bis).
 *        No sync field of any kind (SOC-11: no device_id, no client timestamp, no
 *        version, no tombstone). */
/** knex deprecation-safe create-if-missing (the warned createTableIfNotExists is
 *  deprecated for new code): check first, create only when absent — the idempotency
 *  convention of the runner stays satisfied. */
async function createIfMissing(db: Knex, table: string, build: (t: Knex.CreateTableBuilder) => void): Promise<void> {
  if (await db.schema.hasTable(table)) return;
  await db.schema.createTable(table, build);
}

export const MIGRATIONS: readonly Migration[] = [
  {
    id: '001_referentials',
    up: async (db) => {
      await createIfMissing(db, 'users', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable().primary();
      });
      await createIfMissing(db, 'ingredients', (t) => {
        t.string('ingredient_id', REFERENTIAL_ID.ingredient).notNullable().primary();
      });
      await createIfMissing(db, 'units', (t) => {
        t.string('unit_id', REFERENTIAL_ID.unit).notNullable().primary();
      });
    },
  },
  {
    id: '002_stock_entries',
    up: async (db) => {
      await createIfMissing(db, 'stock_entries', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('ingredient_id', REFERENTIAL_ID.ingredient).notNullable();
        t.decimal('quantity', 14, 4).nullable();
        t.string('unit_id', REFERENTIAL_ID.unit).nullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
        t.primary(['user_id', 'ingredient_id']);
        // Named FKs: the SQL error classification (errors.ts) keys the 1451/1452
        // translation on the CONSTRAINT name, never on message text.
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('stock_entries_user_fk');
        t.foreign('ingredient_id')
          .references('ingredient_id')
          .inTable('ingredients')
          .withKeyName('stock_entries_ingredient_fk');
        t.foreign('unit_id').references('unit_id').inTable('units').withKeyName('stock_entries_unit_fk');
      });
      // MySQL DDL has no `IF NOT EXISTS` for constraints: each named constraint is added
      // only when absent (queried in information_schema), keeping a re-run after a
      // half-applied attempt idempotent (Étape A convention).
      const hasConstraint = async (name: string): Promise<boolean> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          ['stock_entries', name]
        );
        return Number(result[0][0].n) > 0;
      };
      const addConstraint = async (name: string, definition: string): Promise<void> => {
        if (await hasConstraint(name)) return;
        await db.raw(`ALTER TABLE stock_entries ADD CONSTRAINT ${name} ${definition}`);
      };
      await addConstraint('stock_entries_quantity_positive', 'CHECK (quantity > 0)');
      await addConstraint(
        'stock_entries_quantity_unit_pair',
        'CHECK ((quantity IS NULL AND unit_id IS NULL) OR (quantity IS NOT NULL AND unit_id IS NOT NULL))'
      );
    },
  },
  {
    // Domaine User (GO U1) — additive, non destructive: the PK `user_id` and the FK
    // `stock_entries_user_fk` are untouched; only columns and named constraints are added.
    // Column shapes match the core rules (3–32 lowercase username, E.164 phone,
    // socle states) — the CHECKs are defense in depth, the core stays the rule source.
    id: '003_user',
    up: async (db) => {
      const table = 'users';
      const addColumnIfMissing = async (name: string, definition: string, after?: string): Promise<void> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.COLUMNS' +
            ' WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
          [table, name]
        );
        if (Number(result[0][0].n) > 0) return;
        await db.raw(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}${after ? ` AFTER ${after}` : ''}`);
      };
      await addColumnIfMissing('username', 'varchar(32) NOT NULL', 'user_id');
      await addColumnIfMissing('email', 'varchar(254) NOT NULL', 'username');
      await addColumnIfMissing('first_name', 'varchar(50) NOT NULL', 'email');
      await addColumnIfMissing('last_name', 'varchar(50) NOT NULL', 'first_name');
      await addColumnIfMissing('display_name', 'varchar(101) NOT NULL', 'last_name');
      await addColumnIfMissing('phone', 'varchar(16) NULL', 'display_name');
      await addColumnIfMissing('preferred_language', 'varchar(16) NOT NULL', 'phone');
      await addColumnIfMissing('status', "varchar(32) NOT NULL DEFAULT 'pending_verification'", 'preferred_language');
      await addColumnIfMissing('deletion_requested_at', 'datetime(3) NULL', 'status');
      await addColumnIfMissing('created_at', 'datetime(3) NOT NULL', 'deletion_requested_at');
      await addColumnIfMissing('updated_at', 'datetime(3) NOT NULL', 'created_at');
      const hasConstraint = async (name: string): Promise<boolean> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          [table, name]
        );
        return Number(result[0][0].n) > 0;
      };
      const addConstraint = async (name: string, definition: string): Promise<void> => {
        if (await hasConstraint(name)) return;
        await db.raw(`ALTER TABLE ${table} ADD CONSTRAINT ${name} ${definition}`);
      };
      // Uniqueness holds for soft-deleted accounts too: the row stays, the UNIQUE covers it
      // (A-10 — username and e-mail reserved permanently, no grace period).
      await addConstraint('users_username_uk', 'UNIQUE (username)');
      await addConstraint('users_email_uk', 'UNIQUE (email)');
      await addConstraint(
        'users_status_chk',
        "CHECK (status IN ('pending_verification','active','disabled','deleted'))"
      );
      // The username shape mirrors the core rule (3–32, lowercase, alphanumeric first and
      // last, [a-z0-9._-] inside). The 'c' flag is REQUIRED: the table collation is
      // case-insensitive, so a bare REGEXP would let uppercase through the [a-z] classes.
      await addConstraint(
        'users_username_shape_chk',
        "CHECK (REGEXP_LIKE(username, '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$', 'c'))"
      );
      await addConstraint(
        'users_email_shape_chk',
        "CHECK (REGEXP_LIKE(email, '^[^@[:space:]]+@[^@[:space:]]+\\\\.[^@[:space:]]{2,}$', 'c'))"
      );
      await db.raw('CREATE INDEX users_status_idx ON users (status)').catch((error: unknown) => {
        // Idempotence for a half-applied attempt: an existing index is not a failure.
        const message = error instanceof Error ? error.message : String(error);
        if (!/Duplicate key name/i.test(message)) throw error;
      });
    },
  },
  {
    // 004 — the AUTHENTICATION tables (GO U2): conceptual 1:1 with users, never
    // multi-provider (the cadrage); only hashed tokens are stored, NEVER a raw token
    // (sessions opaque revoked in base, e-mail tokens with usage unique, reset tokens).
    // `users.last_login` is added to the socle table (ADD COLUMN — never a replacement).
    id: '004_authentication',
    up: async (db) => {
      const table = 'users';
      const addColumnIfMissing = async (name: string, definition: string, after?: string): Promise<void> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.COLUMNS' +
            ' WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
          [table, name]
        );
        if (Number(result[0][0].n) > 0) return;
        await db.raw(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}${after ? ` AFTER ${after}` : ''}`);
      };
      await addColumnIfMissing('last_login', 'datetime(3) NULL', 'updated_at');

      // Credentials — conceptual 1:1, the PK is the FK: no orphan credentials possible.
      await createIfMissing(db, 'authentication', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable().primary();
        t.string('password_phc', 255).notNullable();
        t.integer('failed_attempts').notNullable().defaultTo(0);
        t.datetime('locked_until', { precision: 3 }).nullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('authentication_user_fk');
      });

      // Revocable sessions in base — the token hash (SHA-256 hex) is the PK; the raw
      // token NEVER reaches the storage.
      await createIfMissing(db, 'sessions', (t) => {
        t.string('token_hash', 64).notNullable().primary();
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.tinyint('remember_me').notNullable().defaultTo(0);
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('last_seen_at', { precision: 3 }).notNullable();
        t.datetime('expires_at', { precision: 3 }).notNullable();
        t.datetime('absolute_expires_at', { precision: 3 }).notNullable();
        t.datetime('revoked_at', { precision: 3 }).nullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('sessions_user_fk');
      });
      await createIndexIfMissing(db, 'sessions_user_idx', 'sessions (user_id)');
      await createIndexIfMissing(db, 'sessions_expires_idx', 'sessions (expires_at)');

      // E-mail verification and change tokens (usage unique, atomic consumption).
      await createIfMissing(db, 'email_tokens', (t) => {
        t.string('token_hash', 64).notNullable().primary();
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('purpose', 16).notNullable();
        t.string('new_email', 254).nullable();
        t.datetime('expires_at', { precision: 3 }).notNullable();
        t.datetime('used_at', { precision: 3 }).nullable();
        t.datetime('revoked_at', { precision: 3 }).nullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('email_tokens_user_fk');
      });
      await createIndexIfMissing(db, 'email_tokens_user_purpose_idx', 'email_tokens (user_id, purpose)');

      // Password reset tokens (usage unique). No e-mail column: the token resolves the
      // user; the anti-enumeration answer never confirms an address.
      await createIfMissing(db, 'password_tokens', (t) => {
        t.string('token_hash', 64).notNullable().primary();
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.datetime('expires_at', { precision: 3 }).notNullable();
        t.datetime('used_at', { precision: 3 }).nullable();
        t.datetime('revoked_at', { precision: 3 }).nullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('password_tokens_user_fk');
      });
      await createIndexIfMissing(db, 'password_tokens_user_idx', 'password_tokens (user_id)');

      // The security parameters (A-4/A-5): one singleton row, documented defaults when
      // absent — the adapter supplies them, no seed data here.
      await createIfMissing(db, 'security_settings', (t) => {
        t.integer('id').notNullable().primary();
        t.integer('session_inactivity_minutes').notNullable();
        t.integer('session_absolute_hours').notNullable();
        t.integer('session_remember_days').notNullable();
        t.integer('lockout_max_attempts').notNullable();
        t.integer('lockout_minutes').notNullable();
        t.tinyint('lockout_auto_unlock').notNullable().defaultTo(1);
        t.integer('email_token_ttl_minutes').notNullable();
        t.integer('password_token_ttl_minutes').notNullable();
        t.integer('min_password_length').notNullable();
        t.tinyint('require_digit').notNullable().defaultTo(0);
        t.tinyint('require_uppercase').notNullable().defaultTo(0);
        t.tinyint('require_special').notNullable().defaultTo(0);
        t.datetime('updated_at', { precision: 3 }).notNullable();
      });
      // The purpose column admits only the two validated values (defense in depth).
      const hasConstraint = async (name: string): Promise<boolean> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          ['email_tokens', name]
        );
        return Number(result[0][0].n) > 0;
      };
      if (!(await hasConstraint('email_tokens_purpose_chk'))) {
        await db.raw(
          "ALTER TABLE email_tokens ADD CONSTRAINT email_tokens_purpose_chk CHECK (purpose IN ('verify','change'))"
        );
      }
    },
  },
  {
    id: '005_authorization',
    up: async (db) => {
      // Roles — the system marker is a PROPERTY (is_system), never a name (B1). The
      // line is immutable (see the triggers below); the name is cosmetic.
      await createIfMissing(db, 'roles', (t) => {
        t.string('role_id', 24).notNullable().primary(); // ROL_ + 20 digits
        t.string('name', 64).notNullable();
        t.tinyint('is_system').notNullable().defaultTo(0);
        t.string('status', 16).notNullable().defaultTo('active');
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
        t.unique('name', { indexName: 'roles_name_uk' });
      });
      const addCheckIfMissing = async (table: string, name: string, expression: string): Promise<void> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          [table, name]
        );
        if (Number(result[0][0].n) > 0) return;
        await db.raw(`ALTER TABLE \`${table}\` ADD CONSTRAINT ${name} CHECK (${expression})`);
      };
      await addCheckIfMissing('roles', 'roles_status_chk', "status IN ('active','disabled')");
      await addCheckIfMissing('roles', 'roles_is_system_chk', 'is_system IN (0,1)');

      // Permission assignments (registry lives in CODE — A3-7: no permission catalogue).
      // REGEXP_LIKE with the 'c' flag: canonical shape of permission ids, case-sensitive
      // under utf8mb4_0900_ai_ci (the 'c' flag is MANDATORY here). '[.]' avoids any
      // backslash-escape ambiguity in the CHECK literal.
      await createIfMissing(db, 'role_permissions', (t) => {
        t.string('role_id', 24).notNullable();
        t.string('permission_id', 64).notNullable();
        t.primary(['role_id', 'permission_id']);
        t.foreign('role_id').references('role_id').inTable('roles').withKeyName('role_permissions_role_fk');
      });
      await addCheckIfMissing(
        'role_permissions',
        'role_permissions_id_chk',
        "REGEXP_LIKE(permission_id, '^[a-z][a-z0-9_]{0,30}([.][a-z][a-z0-9_]{0,30})+$', 'c')"
      );

      // Direct role assignments (users ← roles). No nested groups anywhere.
      await createIfMissing(db, 'user_roles', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('role_id', 24).notNullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.primary(['user_id', 'role_id']);
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('user_roles_user_fk');
        t.foreign('role_id').references('role_id').inTable('roles').withKeyName('user_roles_role_fk');
      });
      await createIndexIfMissing(db, 'user_roles_role_idx', 'user_roles (role_id)');

      // Groups.
      await createIfMissing(db, 'groups', (t) => {
        t.string('group_id', 24).notNullable().primary(); // GRP_ + 20 digits
        t.string('name', 64).notNullable();
        t.string('status', 16).notNullable().defaultTo('active');
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
        t.unique('name', { indexName: 'groups_name_uk' });
      });
      await addCheckIfMissing('groups', 'groups_status_chk', "status IN ('active','disabled')");

      await createIfMissing(db, 'group_roles', (t) => {
        t.string('group_id', 24).notNullable();
        t.string('role_id', 24).notNullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.primary(['group_id', 'role_id']);
        t.foreign('group_id').references('group_id').inTable('groups').withKeyName('group_roles_group_fk');
        t.foreign('role_id').references('role_id').inTable('roles').withKeyName('group_roles_role_fk');
      });
      await createIndexIfMissing(db, 'group_roles_role_idx', 'group_roles (role_id)');

      await createIfMissing(db, 'user_groups', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('group_id', 24).notNullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.primary(['user_id', 'group_id']);
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('user_groups_user_fk');
        t.foreign('group_id').references('group_id').inTable('groups').withKeyName('user_groups_group_fk');
      });
      await createIndexIfMissing(db, 'user_groups_group_idx', 'user_groups (group_id)');

      // The ANCHOR of the critical section (A3-14): a single row, locked FOR UPDATE as
      // the FIRST statement of every guarded transaction. Infrastructure row, not seed
      // data — created here, once, idempotently.
      await createIfMissing(db, 'authorization_guard', (t) => {
        t.integer('guard_id').notNullable().primary();
      });
      await addCheckIfMissing('authorization_guard', 'authorization_guard_singleton_chk', 'guard_id = 1');
      await db.raw(
        'INSERT INTO authorization_guard (guard_id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM authorization_guard WHERE guard_id = 1)'
      );

      // Triggers on `roles` (A3-5): installed by ensureAuthorizationTriggers below —
      // called right now AND by every migration run (they need the SUPER privilege,
      // which the runtime account may lack; a later run installs them as soon as the
      // operator fixes the privilege).
      await ensureAuthorizationTriggers(db);
    },
  },
  {
    id: '006_mfa',
    up: async (db) => {
      const addCheckIfMissing = async (table: string, name: string, expression: string): Promise<void> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          [table, name]
        );
        if (Number(result[0][0].n) > 0) return;
        await db.raw(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${expression})`);
      };
      // The U2 MFA model (validated GO): relational columns only — NO JSON/JSONB
      // business data, NO trigger-based security. The secret lives as an AES-256-GCM
      // box (versioned, authenticated) — the encryption KEY lives ONLY in the
      // deployment configuration, never in these tables.
      // Pending enrollment (secret not confirmed yet; replaced by every new start).
      await createIfMissing(db, 'mfa_enrollments', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable().primary();
        t.text('secret_box').notNullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_enrollments_user_fk');
      });
      // The confirmed credential (1:1 with the account) — the single enrolled state.
      await createIfMissing(db, 'mfa_credentials', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable().primary();
        t.text('secret_box').notNullable();
        t.datetime('confirmed_at', { precision: 3 }).notNullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_credentials_user_fk');
      });
      // Recovery codes: SHA-256 hashes only, consumed at most once (guarded update).
      await createIfMissing(db, 'mfa_recovery_codes', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('code_hash', 64).notNullable();
        t.datetime('used_at', { precision: 3 }).nullable();
        t.primary(['user_id', 'code_hash']);
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_recovery_user_fk');
      });
      // TOTP anti-replay: every accepted timestep is reserved ONCE (PK conflict =
      // replay or concurrent second consumption). Periods are absolute counters —
      // clock changes cannot resurrect them.
      await createIfMissing(db, 'mfa_totp_used', (t) => {
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.bigInteger('timestep').notNullable();
        t.datetime('consumed_at', { precision: 3 }).notNullable();
        t.primary(['user_id', 'timestep']);
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_totp_used_user_fk');
      });
      // Login finalization challenges: single-use, TTL-bounded, hashed at rest — the
      // ONLY path from a matched password to a full session when MFA is required.
      await createIfMissing(db, 'mfa_challenges', (t) => {
        t.string('challenge_hash', 64).notNullable().primary();
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.string('purpose', 8).notNullable();
        t.integer('failures').notNullable().defaultTo(0);
        t.datetime('expires_at', { precision: 3 }).notNullable();
        t.datetime('consumed_at', { precision: 3 }).nullable();
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_challenges_user_fk');
      });
      await addCheckIfMissing('mfa_challenges', 'mfa_challenges_purpose_chk', "purpose IN ('verify','enroll')");
      // Recent re-authentication proofs: bound to the SESSION token hash, expired by
      // age, invalidated with the account's sensitive transitions.
      await createIfMissing(db, 'mfa_stepups', (t) => {
        t.string('session_token_hash', 64).notNullable().primary();
        t.string('user_id', REFERENTIAL_ID.user).notNullable();
        t.datetime('verified_at', { precision: 3 }).notNullable();
        t.foreign('user_id').references('user_id').inTable('users').withKeyName('mfa_stepups_user_fk');
      });
      await createIndexIfMissing(db, 'mfa_stepups_user_idx', 'mfa_stepups (user_id)');
    },
  },
  {
    // 007 — the relational change journal (GO L1, arbitrage A8): the single synchronization
    // stream of the migrated relational domains. Each business write records ITS journal
    // rows inside the SAME transaction as the write (atomicity: a rolled-back business
    // write never publishes anything, a committed write always did).
    //
    // Cursor guarantee (the documented proof of the protocol):
    // - `sync_state.last_revision` is advanced FIRST, under `SELECT ... FOR UPDATE` on the
    //   collection's single row: every concurrent writer of the same collection serializes
    //   on that lock, so the revisions handed to two transactions are always ordered by
    //   COMMIT time and form a gapless prefix — a client that has consumed revision N can
    //   never miss a committed change numbered <= N, and can never advance past a change
    //   that is not yet committed (uncommitted increments are invisible and unreserved).
    // - `sync_changes` rows are ordered by (revision, doc_id): the composite cursor
    //   { revision, id } resumes exactly after the last delivered change even inside a
    //   tie (several doc_ids at one revision).
    // - the journal is APPEND-ONLY: no UPDATE on rows still reachable by a cursor; only the
    //   retention purge (purgeSyncJournal, past the client's fullRefreshAfterMs window)
    //   removes old rows — a client older than the retention window re-reads the whole
    //   table (the documented refresh, never a silent loss).
    // - `scope` carries the owner isolation for user-scoped domains (the stock): those rows
    //   are only ever served through their owner-scoped feed, filtered by the uid of the
    //   authenticated session, never published through the generic public gates.
    id: '007_sync_journal',
    up: async (db) => {
      await createIfMissing(db, 'sync_state', (t) => {
        t.string('collection_id', 64).notNullable().primary();
        t.bigInteger('last_revision').notNullable().defaultTo(0);
        t.datetime('updated_at', { precision: 3 }).notNullable();
      });
      await createIfMissing(db, 'sync_changes', (t) => {
        t.string('collection_id', 64).notNullable();
        t.bigInteger('revision').notNullable();
        // uids (~22) ':' ingredient ids (<=64) fit; the longest future scoped id stays bound
        t.string('doc_id', 160).notNullable();
        t.string('scope', 64).notNullable().defaultTo('');
        t.tinyint('deleted').notNullable().defaultTo(0);
        t.datetime('changed_at', { precision: 3 }).notNullable();
        t.primary(['collection_id', 'revision']);
      });
      await createIndexIfMissing(db, 'sync_changes_scope_idx', 'sync_changes (collection_id, scope, revision)');
    },
  },
  {
    // 008 — the referential domain (GO L1, priority domain): the four shared collections
    // recipe_categories / ingredient_categories / countries / languages become real SQL
    // tables and leave the generic DataStore. Localized names stay in COLUMNS of the row
    // (arbitrage A1 — three frozen languages, no join ever to read a name); `countries`
    // keeps its governorates as owned child rows (JSON interdiction), languages keep the
    // registry shape of the i18n core. Trees self-reference with RESTRICT (a parent with
    // children cannot be deleted by accident); regions CASCADE with their country (owned
    // children, no other reference); everything else RESTRICT by default.
    // Columns are the typed translation of the core parsers (parseStoredCategory,
    // parseStoredCountry, parseStoredLanguageRegistryDoc): the core stays the rule source,
    // the CHECKs are defense in depth only.
    id: '008_referentials',
    up: async (db) => {
      const addCheckIfMissing = async (table: string, name: string, expression: string): Promise<void> => {
        const result = await db.raw(
          'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS' +
            ' WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
          [table, name]
        );
        if (Number(result[0][0].n) > 0) return;
        await db.raw(`ALTER TABLE \`${table}\` ADD CONSTRAINT ${name} CHECK (${expression})`);
      };
      const categoryTable =
        (table: string): (() => Promise<void>) =>
        async () => {
          await createIfMissing(db, table, (t) => {
            t.string('id', 64).notNullable().primary();
            t.string('parent_id', 64).nullable();
            t.string('name_fr', 120).notNullable();
            t.string('name_derja', 120).notNullable();
            t.string('name_ar', 120).notNullable();
            t.string('name_derja_ar', 120).nullable();
            t.integer('sort_order').notNullable().defaultTo(0);
            t.string('icon', 8).nullable();
            t.tinyint('built_in').notNullable().defaultTo(0);
            t.bigInteger('revision').notNullable().defaultTo(0);
            t.datetime('created_at', { precision: 3 }).notNullable();
            t.datetime('updated_at', { precision: 3 }).notNullable();
            t.foreign('parent_id').references('id').inTable(table).withKeyName(`${table}_parent_fk`);
          });
          await addCheckIfMissing(table, `${table}_parent_shape_chk`, 'parent_id IS NULL OR parent_id <> id');
        };
      await categoryTable('recipe_categories')();
      await categoryTable('ingredient_categories')();

      await createIfMissing(db, 'countries', (t) => {
        t.string('id', 2).notNullable().primary();
        t.string('dial', 6).notNullable();
        t.tinyint('enabled').notNullable().defaultTo(1);
        t.smallint('postal_digits').nullable();
        t.bigInteger('revision').notNullable().defaultTo(0);
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
      });
      await addCheckIfMissing(
        'countries',
        'countries_dial_shape_chk',
        "REGEXP_LIKE(dial, '^\\\\+[1-9][0-9]{0,3}$', 'c')"
      );
      await createIfMissing(db, 'country_regions', (t) => {
        t.string('country_id', 2).notNullable();
        t.string('region_id', 40).notNullable();
        t.string('name_fr', 80).notNullable();
        t.string('name_ar', 80).notNullable();
        t.primary(['country_id', 'region_id']);
        t.foreign('country_id')
          .references('id')
          .inTable('countries')
          .withKeyName('country_regions_country_fk')
          .onDelete('CASCADE');
      });

      await createIfMissing(db, 'languages', (t) => {
        t.string('code', 16).notNullable().primary();
        t.string('dir', 3).notNullable();
        t.tinyint('is_active').notNullable().defaultTo(1);
        t.integer('sort_order').notNullable().defaultTo(0);
        t.bigInteger('revision').notNullable().defaultTo(0);
        t.datetime('created_at', { precision: 3 }).notNullable();
        t.datetime('updated_at', { precision: 3 }).notNullable();
      });
      await addCheckIfMissing('languages', 'languages_direction_chk', "dir IN ('ltr','rtl')");
    },
  },
];

/** The `roles` triggers of the SQL defense in depth (A3-5, MySQL-only):
 *  1) is_system is IMMUTABLE: no UPDATE may promote or demote it;
 *  2) the system line cannot be DELETEd (B1);
 *  3) an INSERT with is_system = 1 is reserved for the bootstrap identity (USER() —
 *     the CONNECTING user, never CURRENT_USER() which would read the DEFINER). The
 *     username part is compared: the deployment rule mandates a single-host bootstrap
 *     account, and the CLI self-checks its full identity.
 *
 * Idempotent, best-effort on the SUPER privilege (MySQL 1419 when the binary log is
 * enabled): a privilege gap is a DEPLOYMENT GAP, loudly reported, never a silent
 * fallback — the backend layers enforce the same rules meanwhile. */
export async function ensureAuthorizationTriggers(db: Knex): Promise<void> {
  const createTriggerIfMissing = async (name: string, timing: string, body: string): Promise<void> => {
    const existing = await db.raw(
      'SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = ?',
      [name]
    );
    if (Number(existing[0][0].n) > 0) return;
    try {
      await db.raw(`CREATE TRIGGER ${name} ${timing} ON roles FOR EACH ROW ${body}`);
    } catch (error) {
      const err = error as { errno?: number; code?: string; message?: string };
      const privilegeGap =
        err.errno === 1419 || err.code === 'ER_NEED_SUPER' || String(err.message ?? '').includes('SUPER privilege');
      if (!privilegeGap) throw error;
      console.warn(
        `[migrations] trigger ${name} NOT installed (needs SUPER or log_bin_trust_function_creators=1). ` +
          'SQL-layer defense in depth is incomplete in this environment — fix the privilege and re-run db:migrate.'
      );
    }
  };
  await createTriggerIfMissing(
    'roles_anti_promotion_bu',
    'BEFORE UPDATE',
    "IF NEW.is_system <> OLD.is_system THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'authorization: is_system is immutable'; END IF"
  );
  await createTriggerIfMissing(
    'roles_immutable_delete_bd',
    'BEFORE DELETE',
    "IF OLD.is_system = 1 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'authorization: the system role line cannot be deleted'; END IF"
  );
  await createTriggerIfMissing(
    'roles_bootstrap_insert_bi',
    'BEFORE INSERT',
    "IF NEW.is_system = 1 AND SUBSTRING_INDEX(USER(), '@', 1) <> 'bootstrap_admin' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'authorization: is_system insert is reserved for the bootstrap identity'; END IF"
  );
}

/** knex deprecation-safe index creation: check first, create only when absent. */
async function createIndexIfMissing(db: Knex, name: string, definition: string): Promise<void> {
  const result = await db.raw(
    'SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME = ?',
    [name]
  );
  if (Number(result[0][0].n) > 0) return;
  await db.raw(`CREATE INDEX ${name} ON ${definition}`);
}
