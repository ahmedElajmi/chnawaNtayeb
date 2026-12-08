import express from 'express';
import { legacyRedirect, setCatalogSource } from './seo';
import { securityHeadersMiddleware } from './headers';
import { createFirestoreStore } from './storage/firestoreStore';
import { createMysqlStore, ensureMysqlStorageSchema } from './storage/mysqlStore';
import { createMysqlConnection, readMysqlConfig } from './infrastructure/mysql/connection';
import { getAdminFirestore } from './firebaseAdmin';
import type { DataStore } from './storage/types';
import { runMigrations, MIGRATIONS } from './infrastructure/mysql/migrations';
import { createMysqlReferentialCollections } from './infrastructure/mysql/referentialRepository';
import { createMysqlStockSyncSource } from './infrastructure/mysql/stockSyncSource';
import { EMPTY_FARMS, type RelationalSyncFarms } from './referentials/referentialRepository';
import type { IdentityResolver } from './authorization/identityHttp';
import { createU3IdentityResolver } from './authorization/identityHttp';
import { createSensitiveStepUpGuard } from './authorization/stepUpPolicy';
import { backofficeHttpRoutes } from './authorization/backofficeHttpRoutes';
import { createMysqlAuthorizationPort } from './infrastructure/mysql/authorizationRepository';
import { createMysqlMfaRepository } from './infrastructure/mysql/mfaRepository';
import { readMfaEncryptionKey, readStepUpTtlSeconds } from './authentication/mfa/config';
import { bindMfaRuntime } from './authentication/mfa/runtime';
import { mfaHttpRoutes } from './authentication/mfa/httpRoutes';
import { ADMIN_PERMISSION } from '@/core/authorization';
import { contractPublishedCatalog } from './storage/publishedCatalog';
import { seedUnitRegistry } from './storage/unitRegistrySeed';
import type { VisionProvider } from './vision/visionProvider';
import { adminDataRoutes } from './routes/adminDataRoutes';
import { dataRoutes } from './routes/dataRoutes';
import { kitchenRoutes } from './routes/kitchenRoutes';
import { stockRoutes } from './routes/stockRoutes';
import { createStockRepositoryFromEnv } from './infrastructure/mysql/stockRepository';
import {
  createMysqlSessionRepository,
  createMysqlSecuritySettingsRepository,
  createMysqlAuthenticationRepository,
  createMysqlSecurityTokenRepository,
  createMysqlRegistration,
} from './infrastructure/mysql/authenticationRepository';
import { createMysqlUserRepository } from './infrastructure/mysql/userRepository';
import { createUserSessionHttpBridge } from './authentication/sessionHttp';
import { authHttpRoutes } from './authentication/httpRoutes';
import { FakeMailSender } from './infrastructure/memory/authenticationStore';
import { seoRoutes } from './routes/seoRoutes';
import { VISION_PATH, visionRoutes } from './routes/visionRoutes';

export interface AppDependencies {
  /** The U2 world (identity + sessions + credentials). When absent, the production
   *  default builds it from the MySQL environment; a NULL U2 world keeps every
   *  authenticated route fail-closed (401/503) — never a legacy fallback. */
  u2?: import('./authentication/httpRoutes').AuthHttpDeps;
  /** The encryption key of the MFA secrets at rest (tests inject a fixed test key;
   *  production reads MFA_ENCRYPTION_KEY — absent = fail-closed). */
  mfaKey?: Buffer;
  /** The U3 authorization port (read + mutations + critical section). When absent, the
   *  production default builds it from MySQL; tests inject the memory port of the same
   *  world as `u2`. */
  u3?: import('./authorization/mutationPorts').AuthorizationPort & {
    critical: { runGuarded: <T>(work: (tx: unknown) => Promise<T>) => Promise<T> };
  };
  /** Fridge photo AI; null = scanner disabled */
  vision: VisionProvider | null;
}

/**
 * Selects the provider from DATA_STORE (default `firestore`). An unknown value is a startup
 * error, never a silent fallback (GO M1/B-1: the local Memory and SQLite branches are GONE —
 * MySQL is the reference engine for the dev/test runs; the production switch stays the one
 * global migration, never this setting).
 */
async function createDataStore(): Promise<DataStore | null> {
  const raw = process.env.DATA_STORE ?? 'firestore';
  if (raw !== 'firestore' && raw !== 'mysql') {
    throw new Error(`DATA_STORE="${raw}" is unknown: expected firestore | mysql`);
  }
  switch (raw) {
    case 'mysql': {
      // Fail-closed: readMysqlConfig throws a precise error when MYSQL_USER/MYSQL_DATABASE
      // (and a valid MYSQL_PORT) are missing — never a silent fallback to another engine.
      const db = createMysqlConnection(readMysqlConfig());
      // The relational schema first (idempotent runner, GET_LOCK-serialized): the socle
      // tables (001–006) AND the L1 domain tables (referentials + sync journal). A missing
      // migration is a deployment gap — answered loudly by the migration runner.
      await runMigrations(db, MIGRATIONS);
      await ensureMysqlStorageSchema(db);
      const store = createMysqlStore(db);
      // Migration M1 (lot F2-L2-a): seed the central unit registry (idempotent, re-runnable).
      await seedUnitRegistry(store);
      return store;
    }
    default: {
      const adminDb = getAdminFirestore();
      if (!adminDb) return null;
      const store = createFirestoreStore(adminDb);
      // Migration M1 (lot F2-L2-a): seed the central unit registry (idempotent, re-runnable).
      await seedUnitRegistry(store);
      return store;
    }
  }
}

/**
 * The relational farms of the L1 domain (GO L1): the migrated referential collections ride
 * the SAME data endpoints (their change feed reads the relational journal, their writes
 * are the atomic business+journal transactions); the stock publishes its owner-scoped
 * feed the same way. ONLY the MySQL provider farms them — Firestore keeps the generic
 * store for these collections until the cutover (no hybrid write anywhere).
 */
async function createRelationalFarms(db: ReturnType<typeof createMysqlConnection>): Promise<RelationalSyncFarms> {
  const collections = createMysqlReferentialCollections(db);
  return { collections, ownerFeeds: [createMysqlStockSyncSource(db)] };
}

/** API of the app (the web pages are added by server.ts: Vite in dev, dist/ in production). */
/** Transport bound for /api/kitchen (lot F1 A1, chef-validated): the full-caps legitimate
 *  worst case measured 2 435 950 bytes (report 2026-11-20, config C1, HTTP 200); 3 MiB =
 *  3 145 728 bytes leaves +29.13 % (C2: 2 567 965 bytes, +22.50 %). Business caps remain the
 *  reference protection; above the bound body-parser answers 413 before any handler. */
const KITCHEN_BODY_LIMIT = '3mb';

export async function createApiApp({ u2, u3, mfaKey, vision }: AppDependencies): Promise<express.Express> {
  const app = express();
  // Render (and most hosts) put the app behind one proxy: needed for correct client IPs in rate limiting
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Defense in depth: descriptive headers and a CSP over mechanisms the app never uses
  app.use(securityHeadersMiddleware());

  // Addresses of the French era answer with a permanent redirect (SEO transfer, query kept)
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const target = legacyRedirect(req.path);
    if (!target) return next();
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    return res.redirect(301, target + query);
  });

  // Small JSON bodies everywhere, except the photo upload, the data batches (catalog
  // import / replace) which carry many documents and have their own limits, and the kitchen
  // sync (the dedicated 3 MiB bound above — the full-caps worst case measured under it)
  const smallJson = express.json({ limit: '100kb' });
  const bigJson = express.json({ limit: '5mb' });
  const kitchenJson = express.json({ limit: KITCHEN_BODY_LIMIT });
  // Exact match: /api/kitchen itself and its real sub-routes (/api/kitchen/history), never
  // a sibling path that merely starts with the same prefix (e.g. /api/kitchenX) — no
  // accidental widening beyond the kitchen route space (lot F1 A1).
  const isKitchenPath = (path: string): boolean => path === '/api/kitchen' || path.startsWith('/api/kitchen/');
  app.use((req, res, next) => {
    if (req.path === VISION_PATH || req.path.startsWith('/api/data/')) return bigJson(req, res, next);
    if (isKitchenPath(req.path)) return kitchenJson(req, res, next);
    return smallJson(req, res, next);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });
  // The storage contract: the selected provider behind it, anything else changed nowhere else.
  // No provider configured (no service account): the endpoints degrade, as before.
  const dataStore = await createDataStore();
  // The relational farms ride the configured database when the MySQL provider is selected
  // (a second pool over the same base — the referential domain and the stock journal live
  // side by side with the generic engine until their next migration lands). Firestore
  // keeps the generic store for these collections until the cutover: no hybrid write.
  const relational: RelationalSyncFarms =
    (process.env.DATA_STORE ?? 'firestore') === 'mysql'
      ? await createRelationalFarms(createMysqlConnection(readMysqlConfig()))
      : EMPTY_FARMS;
  // The server-side SEO pages read the public catalog through the same contract
  setCatalogSource(contractPublishedCatalog(dataStore));
  // The U2 authentication HTTP exposure (U4 Lot 1): the MySQL-backed U2 repositories when
  // the environment configures MySQL, a fail-closed 503 storage-unavailable router
  // otherwise (never a fallback to the legacy HMAC). The SAME connection serves the
  // Stock session bridge below — one U2 identity, one source of sessions.
  const u2Deps =
    u2 ??
    (createStockRepositoryFromEnv()
      ? (() => {
          const authDb = createMysqlConnection(readMysqlConfig());
          return {
            users: createMysqlUserRepository(authDb),
            authentication: createMysqlAuthenticationRepository(authDb),
            sessions: createMysqlSessionRepository(authDb),
            tokens: createMysqlSecurityTokenRepository(authDb),
            settings: createMysqlSecuritySettingsRepository(authDb),
            registration: createMysqlRegistration(authDb),
            // Fake sender in development (no real e-mail ever sent; tokens are never
            // logged). The SMTP adapter is a deployment-time concern (validated decision).
            mail: new FakeMailSender(true),
            mfaRepository: createMysqlMfaRepository(authDb),
          };
        })()
      : null);
  // The U3 authorization port (the single permission authority) is needed BEFORE the
  // login routes mount: the MFA binding derives the privilege oracle from it.
  const u2Bridge = u2Deps
    ? createUserSessionHttpBridge({ users: u2Deps.users, sessions: u2Deps.sessions, settings: u2Deps.settings })
        .verifyBearerToken
    : null;
  const authorizationPort =
    u3 ?? (u2Deps ? createMysqlAuthorizationPort(createMysqlConnection(readMysqlConfig())) : null);
  // The U2 MFA runtime (Lot MFA) — bound through the ONE shared helper (audit D-1/D-2:
  // production and the E2E harness share the exact same binding; a world built here
  // without the runtime can NEVER let a privileged account through the login).
  const mfaService = u2Deps
    ? bindMfaRuntime(u2Deps, {
        key: mfaKey ?? readMfaEncryptionKey(),
        privilegedOf: authorizationPort ? (userId) => authorizationPort.can(userId, ADMIN_PERMISSION) : undefined,
        // The step-up window is a deployment setting, read ONCE at startup and refused
        // if invalid (Lot 3): 3600 s by default, never a silent fallback.
        policy: { stepUpTtlMs: readStepUpTtlSeconds() * 1000 },
      })
    : null;
  app.use(authHttpRoutes(u2Deps));
  // The identity of EVERY endpoint call, bound once: the U2 session (subject) + the U3
  // permissions (rights). No legacy token path survives the cutover.
  const identity: IdentityResolver =
    u2Bridge && authorizationPort
      ? createU3IdentityResolver({ verifyBearerToken: u2Bridge, authorization: authorizationPort })
      : async () => ({ owner: false, canPublish: false, canManage: false });
  // The R-2 policy for the SENSITIVE DataStore mutations (publish/unpublish/import,
  // settings/publish): MFA obligations + a recent re-authentication of THIS session —
  // the ONE central guard, fail-closed without the runtime.
  // The MFA HTTP surface of U2 (enrollment, login finalization, recovery, step-up).
  app.use(mfaHttpRoutes(mfaService ? { auth: u2Deps!, mfa: mfaService } : null));
  const sensitiveStepUp =
    u2Deps && mfaService
      ? createSensitiveStepUpGuard({
          mfa: mfaService,
          verifyBearerSession: createUserSessionHttpBridge({
            users: u2Deps.users,
            sessions: u2Deps.sessions,
            settings: u2Deps.settings,
          }).verifyBearerSession,
          fail: (res, status, code, message) => res.status(status).json({ error: { code, message, details: null } }),
        })
      : undefined;
  // The backoffice over U2/U3: the legacy env-password HMAC login is GONE.
  app.use(
    backofficeHttpRoutes(
      u2Deps && authorizationPort && mfaService
        ? {
            auth: {
              users: u2Deps.users,
              authentication: u2Deps.authentication,
              sessions: u2Deps.sessions,
              settings: u2Deps.settings,
            },
            authorization: authorizationPort,
            authorizationService: {
              users: u2Deps.users,
              port: authorizationPort,
              critical: authorizationPort.critical,
            },
            mfa: mfaService,
          }
        : null
    )
  );
  // The personal kitchen data of signed-in accounts (guests keep theirs on the device;
  // the collection is server-only: never served by the data endpoints)
  app.use(kitchenRoutes(dataStore, { sessionVerifier: u2Bridge ?? undefined }));
  // The stock socle (Étape B, L3 finalization): MySQL adapter when the environment
  // configures it, degraded to 503 storage_unavailable otherwise (same honesty as a null
  // DataStore). The session check is the U2 OPAQUE session bridge (the same validated
  // mechanisms as login — never the legacy HMAC); no MySQL configured = no verifier =
  // fail-closed 401 (the 503 stays reachable for a valid session).
  const stockRepository = createStockRepositoryFromEnv();
  app.use(stockRoutes(stockRepository, { sessionVerifier: u2Bridge ?? undefined }));
  app.use(adminDataRoutes(dataStore, identity, u2Deps ? u2Deps.users : undefined, sensitiveStepUp));
  // The same R-2' policy guards the GENERIC data endpoints' direct writes to the public
  // catalog (recipes, ingredients, categories, units, translations, languages, themes).
  app.use(dataRoutes(dataStore, identity, sensitiveStepUp, relational));
  app.use(visionRoutes(vision));
  app.use(seoRoutes());

  // No unrouted API path ever reaches the SPA fallback (server.ts serves index.html for
  // the other GETs): a client expects a machine-readable failure. This also unmasks old
  // endpoints — an HTML 200 on a GET silently masqueraded a dead route (audit public MFA).
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown API route.', details: null } });
  });

  return app;
}
