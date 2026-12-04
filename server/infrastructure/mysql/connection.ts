import knex, { type Knex } from 'knex';

/**
 * MySQL connection of the socle Stock (Étape A — GO « préparation technique MySQL »).
 * The ONLY place of the project that knows the MySQL driver (knex/mysql2): every other
 * layer talks to ports. No Docker is assumed — the connection targets the chef's local
 * MySQL server, configured by environment variables (never committed).
 *
 * Conventions (documented in docs/evolutions/fondations-techniques/socle-stock/evolution.md):
 * - DATETIME(3) columns, always UTC: the connection is pinned to 'Z' so a JS Date is
 *   written and read in UTC on every platform (MySQL TIMESTAMP is avoided: 32-bit, 2038);
 * - charset utf8mb4;
 * - an unknown configuration is a loud startup error, never a silent fallback.
 */

export interface MysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Opt-in (MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=true): lets mysql2 fetch the RSA public
   * key it needs for `caching_sha2_password` over a plain connection. Accepting the
   * key from the network is only acceptable on a trusted link (local dev). Production
   * must use TLS instead — never enable this flag there. */
  allowPublicKeyRetrieval: boolean;
}

/** Reads the connection from the environment; missing required variable = loud startup error. */
export function readMysqlConfig(env: NodeJS.ProcessEnv = process.env): MysqlConfig {
  const host = env.MYSQL_HOST?.trim() || '127.0.0.1';
  const port = env.MYSQL_PORT?.trim() ? Number(env.MYSQL_PORT) : 3306;
  const user = env.MYSQL_USER?.trim() ?? '';
  const password = env.MYSQL_PASSWORD ?? '';
  const database = env.MYSQL_DATABASE?.trim() ?? '';
  const missing = [...(user ? [] : ['MYSQL_USER']), ...(database ? [] : ['MYSQL_DATABASE'])];
  if (missing.length > 0 || !Number.isInteger(port) || port <= 0) {
    throw new Error(
      `MySQL configuration incomplete: set ${missing.join(', ')} (and a valid MYSQL_PORT) in .env — never committed`
    );
  }
  const allowPublicKeyRetrieval = env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL?.trim() === 'true';
  return { host, port, user, password, database, allowPublicKeyRetrieval };
}

/** The single MySQL connection factory of the application (knex + mysql2). */
export function createMysqlConnection(config: MysqlConfig): Knex {
  return knex({
    client: 'mysql2',
    connection: {
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      charset: 'utf8mb4',
      // Opt-in only (local dev): see MysqlConfig.allowPublicKeyRetrieval.
      ...(config.allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
      // Every DATETIME travels as UTC ('Z') in both directions — the app never reads
      // the server session time zone.
      timezone: 'Z',
      typeCast: (field: { type: string; string: () => string | null }) => {
        if (field.type === 'DATETIME') {
          const value = field.string();
          return value === null ? null : new Date(value.replace(' ', 'T') + 'Z');
        }
        return field.string();
      },
    },
    pool: {
      min: 0,
      max: 10,
      // A3-16(a) — uniform InnoDB lock-wait budget, set ONCE per pooled connection: the
      // value is identical on every connection, so no per-operation session state can
      // leak between queries. Applies to the whole runtime pool (Authorization guard,
      // U1 profile updates, Stock upserts — every lock wait is capped at 30 s and the
      // contention budget retries). The migration runner uses its own connection.
      afterCreate: (conn: unknown, done: (err: unknown) => void) => {
        (conn as { query: (sql: string, cb: (err: unknown) => void) => void }).query(
          'SET SESSION innodb_lock_wait_timeout = 30',
          done
        );
      },
    },
  });
}
