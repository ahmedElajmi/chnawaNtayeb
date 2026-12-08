import express from 'express';
import rateLimit from 'express-rate-limit';
import type { DataStore, WriteOp } from '../storage/types';
import { collectionSpec, isSensitiveDirectMutation } from '../storage/collections';
import { computeChanges } from '../storage/gateway';
import type { IdentityResolver } from '../authorization/identityHttp';
import type { SensitiveStepUpGuard } from '../authorization/stepUpPolicy';
import { raiseWatermark } from '../storage/watermark';
import { DocumentValidationError } from '../storage/validation';
import { EMPTY_FARMS, type RelationalSyncFarms } from '../referentials/referentialRepository';

/** Body of the batched change feed: the client's newest revision per collection. */
interface ChangesBody {
  rev?: Record<string, unknown>;
}

/**
 * The data endpoints the whole client talks to (visitors read, proved editors write):
 * the batched change feed, single-document reads, batch writes and a field query.
 * Server-only collections (users, auth, settings, version histories) never pass here.
 */
export function dataRoutes(
  store: DataStore | null,
  /** The bound U2/U3 identity resolver — REQUIRED (fail-closed: without it, every call is a visitor) */
  resolver: IdentityResolver,
  /** The SENSITIVE-mutation policy (audit R-2'): the generic write endpoints also reach
   *  the LIVE public catalog (recipes, ingredients, categories, units, translations,
   *  languages, themes) — those direct mutations demand the same recent
   *  re-authentication of THIS session as the review workflow's publish step. The
   *  drafts (`*_workspace`) and the manager collections keep their existing gates only.
   *  REQUIRED — its absence keeps the sensitive direct writes fail-closed (403). */
  sensitiveStepUp?: SensitiveStepUpGuard,
  /** The relational farms (GO L1): the migrated collections ride the SAME endpoints —
   *  the writes go to their domain source (atomic business + journal transaction), the
   *  change feed reads the relational journal. The stock's owner-scoped feed is published
   *  with the session's uid ONLY. All the identity gates below stay upstream of it. */
  relational: RelationalSyncFarms = EMPTY_FARMS
): express.Router {
  const resolveIdentity = resolver;
  const router = express.Router();

  // Idle polls cost nothing server-side (the watermark shortcut): a generous read limit
  const pollLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  });
  // Writes cost a database write each: per-IP floor to absorb any abuse
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  });
  // A batch write moves many documents at once (catalog import): few calls, many docs
  const batchLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  });

  const unavailable = (res: express.Response) => res.status(503).json({ ok: false, error: 'storage_unavailable' });
  const forbidden = (res: express.Response) => res.status(403).json({ ok: false, error: 'forbidden' });
  /** The storage layer refused the write before touching the provider: a 400, not a crash. */
  const invalid = (res: express.Response, error: unknown) => {
    if (error instanceof DocumentValidationError) {
      return res
        .status(400)
        .json({ ok: false, error: error.code === 'invalid_id' ? 'invalid_id' : 'invalid_document' });
    }
    throw error;
  };

  /** Writes through the endpoints are refused for server-only collections. */
  const writable = (name: string, canManage: boolean) => {
    const spec = collectionSpec(name);
    if (!spec) return null;
    if (spec.write === 'server') return null;
    if (spec.write === 'manager' && !canManage) return null;
    return spec;
  };

  /** The SENSITIVE direct-write gate (audit R-2'): fail-closed — WITHOUT a mounted guard
   *  a sensitive mutation is refused (the same default as the admin routes). */
  const requireSensitive: SensitiveStepUpGuard =
    sensitiveStepUp ??
    (async (_req, res) => {
      res.status(403).json({ ok: false, error: 'forbidden' });
      return false;
    });

  /** Relational source of a migrated collection, or null when the store keeps serving it. */
  const relationalOf = (name: string) => relational.collections[name] ?? null;

  router.post('/api/data/changes', pollLimiter, async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    const body = (req.body ?? {}) as ChangesBody;
    // Cursor negotiation: a plain number is the legacy shape (strict revision); a structured
    // { revision, id? } object is the composite cursor — the client only sends it after a
    // response carried one, so an old server never receives a shape it would ignore.
    const rev: Record<string, number | { revision: number; id?: string }> = {};
    for (const [name, value] of Object.entries(body.rev ?? {})) {
      if (typeof value === 'number' && value >= 0) rev[name] = value;
      else if (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { revision?: unknown }).revision === 'number' &&
        (value as { revision: number }).revision >= 0 &&
        ((value as { id?: unknown }).id === undefined ||
          (typeof (value as { id?: unknown }).id === 'string' && (value as { id: string }).id.length <= 1500))
      ) {
        const cursor = value as { revision: number; id?: string };
        rev[name] =
          cursor.id !== undefined ? { revision: cursor.revision, id: cursor.id } : { revision: cursor.revision };
      }
    }
    const data = await computeChanges(
      rev,
      { read: identity.canManage ? 'admin' : 'public' },
      store,
      relational,
      identity.uid ?? null
    );
    res.json({ ok: true, data });
  });

  // One equality query (e.g. the published versions of an item): proved managers only.
  // Declared before /:name/:id so that "where" is never read as an id.
  router.get('/api/data/:name/where', async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    if (!identity.canManage) return forbidden(res);
    const spec = collectionSpec(req.params.name ?? '');
    if (!spec || spec.read === 'server') return res.status(404).json({ ok: false, error: 'unknown_collection' });
    const field = String(req.query.field ?? '');
    const value = String(req.query.value ?? '');
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(field) || !/^[\w:.-]{1,128}$/.test(value)) {
      return res.status(400).json({ ok: false, error: 'invalid_query' });
    }
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '100'), 10) || 100, 1), 300);
    const relationalSource = relationalOf(spec.name);
    const items = relationalSource?.findWhere
      ? await relationalSource.findWhere(field, value, limit)
      : await store.findWhere(spec.name, field, value, limit);
    return res.json({ ok: true, items });
  });

  // True when the collection holds nothing yet (an import seeds only an empty base).
  router.get('/api/data/:name/empty', async (req, res) => {
    if (!store) return unavailable(res);
    const spec = collectionSpec(req.params.name ?? '');
    if (!spec || spec.read === 'server') return res.status(404).json({ ok: false, error: 'unknown_collection' });
    const identity = await resolveIdentity(req);
    if (spec.read !== 'public' && !identity.canManage) return forbidden(res);
    const delta = relationalOf(spec.name)
      ? await relationalOf(spec.name)!.changes(0, 1)
      : await store.changes(spec.name, 0, 1);
    return res.json({ ok: true, empty: delta.items.length === 0 && delta.removedIds.length === 0 });
  });

  // One document by id: a public collection is readable by anyone, an admin one only by
  // proved managers — except an employee reading their own team record.
  router.get('/api/data/:name/:id', async (req, res) => {
    if (!store) return unavailable(res);
    const spec = collectionSpec(req.params.name ?? '');
    if (!spec) return res.status(404).json({ ok: false, error: 'unknown_collection' });
    const identity = await resolveIdentity(req);
    const id = req.params.id ?? '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' });
    const ownTeamRecord = spec.name === 'admins' && identity.canPublish;
    if (spec.read !== 'public' && !identity.canManage && !ownTeamRecord) return forbidden(res);
    const relationalSource = relationalOf(spec.name);
    const doc = relationalSource ? await relationalSource.get(id) : await store.get(spec.name, id);
    return doc && doc.deleted !== true
      ? res.json({ ok: true, doc })
      : res.status(404).json({ ok: false, error: 'unknown' });
  });

  router.put('/api/data/:name/:id', writeLimiter, async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    if (!identity.canPublish) return forbidden(res);
    const spec = writable(req.params.name ?? '', identity.canManage);
    if (!spec) return res.status(404).json({ ok: false, error: 'unknown_collection' });
    if (isSensitiveDirectMutation(spec) && !(await requireSensitive(req, res))) return;
    const id = req.params.id ?? '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' });
    const parsed = spec.parse((req.body ?? {}).doc);
    if (!parsed) return res.status(400).json({ ok: false, error: 'invalid_document' });
    try {
      const relationalSource = relationalOf(spec.name);
      const revision = relationalSource
        ? await relationalSource.put(id, parsed)
        : await store.put(spec.name, id, parsed);
      raiseWatermark(spec.name, revision);
      return res.json({ ok: true, revision });
    } catch (error) {
      return invalid(res, error);
    }
  });

  router.delete('/api/data/:name/:id', writeLimiter, async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    if (!identity.canPublish) return forbidden(res);
    const spec = writable(req.params.name ?? '', identity.canManage);
    if (!spec) return res.status(404).json({ ok: false, error: 'unknown_collection' });
    if (isSensitiveDirectMutation(spec) && !(await requireSensitive(req, res))) return;
    const id = req.params.id ?? '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' });
    try {
      const relationalSource = relationalOf(spec.name);
      const revision = relationalSource ? await relationalSource.remove(id) : await store.remove(spec.name, id);
      raiseWatermark(spec.name, revision);
      return res.json({ ok: true, revision });
    } catch (error) {
      return invalid(res, error);
    }
  });

  // Many documents at once (catalog import): complete writes, chunked by the client
  router.post('/api/data/:name', batchLimiter, async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    if (!identity.canPublish) return forbidden(res);
    const spec = writable(req.params.name ?? '', identity.canManage);
    if (!spec) return res.status(404).json({ ok: false, error: 'unknown_collection' });
    if (isSensitiveDirectMutation(spec) && !(await requireSensitive(req, res))) return;
    const docs = Array.isArray((req.body ?? {}).docs) ? ((req.body as { docs: unknown[] }).docs as unknown[]) : [];
    if (!docs.length || docs.length > 200) return res.status(400).json({ ok: false, error: 'invalid_batch' });
    const ops: WriteOp[] = [];
    for (const raw of docs) {
      const d = (raw ?? {}) as Record<string, unknown>;
      const id = typeof d.id === 'string' ? d.id : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' });
      const parsed = spec.parse(d);
      if (!parsed) return res.status(400).json({ ok: false, error: 'invalid_document' });
      ops.push({ name: spec.name, id, doc: parsed });
    }
    let revision = 0;
    const relationalSource = relationalOf(spec.name);
    for (const op of ops) {
      revision = relationalSource ? await relationalSource.put(op.id, op.doc) : await store.put(op.name, op.id, op.doc);
    }
    raiseWatermark(spec.name, revision);
    return res.json({ ok: true, revision, written: ops.length });
  });

  // Makes the collection exactly `docs`: the others become deletion markers (same as before).
  router.post('/api/data/:name/replace', batchLimiter, async (req, res) => {
    if (!store) return unavailable(res);
    const identity = await resolveIdentity(req);
    if (!identity.canPublish) return forbidden(res);
    const spec = writable(req.params.name ?? '', identity.canManage);
    if (!spec) return res.status(404).json({ ok: false, error: 'unknown_collection' });
    if (isSensitiveDirectMutation(spec) && !(await requireSensitive(req, res))) return;
    const docs = Array.isArray((req.body ?? {}).docs) ? ((req.body as { docs: unknown[] }).docs as unknown[]) : [];
    if (docs.length > 500) return res.status(400).json({ ok: false, error: 'invalid_batch' });
    const ops: WriteOp[] = [];
    const keep = new Set<string>();
    for (const raw of docs) {
      const d = (raw ?? {}) as Record<string, unknown>;
      const id = typeof d.id === 'string' ? d.id : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ ok: false, error: 'invalid_id' });
      const parsed = spec.parse(d);
      if (!parsed) return res.status(400).json({ ok: false, error: 'invalid_document' });
      keep.add(id);
      ops.push({ name: spec.name, id, doc: parsed });
    }
    let revision = 0;
    const relationalSource = relationalOf(spec.name);
    const keptIds = relationalSource ? await relationalSource.ids() : await store.ids(spec.name);
    for (const id of keptIds) {
      if (!keep.has(id)) ops.push({ name: spec.name, id, doc: { deleted: true } });
    }
    for (const op of ops) {
      if (relationalSource) {
        // A relational remove publishes its tombstone itself (same atomic transaction);
        // the kept ones are final-state puts.
        revision =
          op.doc.deleted === true ? await relationalSource.remove(op.id) : await relationalSource.put(op.id, op.doc);
      } else {
        revision = await store.put(op.name, op.id, op.doc);
      }
    }
    raiseWatermark(spec.name, revision);
    return res.json({ ok: true, revision, written: ops.length, removed: ops.length - keep.size });
  });

  return router;
}
