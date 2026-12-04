import express from 'express';
import rateLimit from 'express-rate-limit';
import { StockRepository, StockRepositoryError } from '../stock/stockRepository';
import { checkStockQuantityUnitDetailed } from '../../src/core/kitchen/entries';
import type { BearerSessionVerifier } from '../authentication/sessionHttp';

/**
 * HTTP module of the stock socle (Étape B — GO « Étape B Stock »): the four routes of
 * the validated contract (§ 8 of the evolution doc). No business logic lives here: the
 * quantity/unit rules are the CORE's (`checkStockQuantityUnit`), the state semantics live
 * in the port, and this module translates transport ⇄ codes.
 *
 * - Owner = the subject of the authenticated session ONLY (SOC-9): the payload is never
 *   consulted for identity. The session is a U2 OPAQUE session verified through the
 *   injected `sessionVerifier` (the U2 HTTP bridge — the legacy HMAC never touches this
 *   socle). Guests have no U2 account: any guest token is simply unknown (401);
 * - errors use the standing conventions: `{ ok: false, error: 'code' }` with
 *   `invalid-credentials` (401), `invalid-input` (400, with a stable `reason` code the
 *   interface translates), `storage_unavailable` (503);
 * - `DELETE` is idempotent (T-4): 204 with no body, even for an absent entry;
 * - a no-op PUT answers 200 without touching `updated_at` (T-5, decided by the adapter);
 * - a dedicated rate limiter (same pattern as the kitchen sync limiter).
 */

/** Structural bound of an ingredient id in the socle schema (VARCHAR(64), T-2). */
const INGREDIENT_ID_MAX = 64;

/** Structural bound of a unit id in the socle schema (VARCHAR(24), T-2). */
const UNIT_ID_MAX = 24;

/** Validates the structural shape of an ingredient id (never a business rule). */
function parseIngredientId(raw: string): string | null {
  if (raw.length === 0 || raw.length > INGREDIENT_ID_MAX) return null;
  if (raw !== raw.trim()) return null;
  if (/[\s/\\]/.test(raw)) return null;
  return raw;
}

/** Structural shape of a unit id (VARCHAR(24)): non-empty, capped, no separator. */
function parseUnitId(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return raw === null ? null : undefined;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > UNIT_ID_MAX || raw !== raw.trim()) {
    return undefined;
  }
  return raw;
}

export function stockRoutes(
  repository: StockRepository | null,
  options: { sessionVerifier?: BearerSessionVerifier; stockLimit?: number } = {}
): express.Router {
  const router = express.Router();

  const stockLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: options.stockLimit ?? 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  });

  // Fail-closed: no verifier wired = NOTHING authenticates (never a silent legacy path,
  // never a silent fallback to the old HMAC). The owner is the U2 session subject (SOC-9).
  const sessionOf = async (req: express.Request): Promise<string | null> => {
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token || !options.sessionVerifier) return null;
    return await options.sessionVerifier(token);
  };
  const unavailable = (res: express.Response) => res.status(503).json({ ok: false, error: 'storage_unavailable' });

  const sendError = (res: express.Response, error: unknown): void => {
    if (error instanceof StockRepositoryError) {
      if (error.code === 'storage-unavailable') return void unavailable(res);
      return void res.status(400).json({ ok: false, error: 'invalid-input', reason: error.code });
    }
    return void unavailable(res);
  };

  router.get('/api/stock', stockLimiter, async (req, res) => {
    const session = await sessionOf(req);
    if (!session) return res.status(401).json({ ok: false, error: 'invalid-credentials' });
    if (!repository) return unavailable(res);
    try {
      return void res.json({ ok: true, entries: await repository.list(session) });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.get('/api/stock/:ingredientId', stockLimiter, async (req, res) => {
    const session = await sessionOf(req);
    if (!session) return res.status(401).json({ ok: false, error: 'invalid-credentials' });
    if (!repository) return unavailable(res);
    const ingredientId = parseIngredientId(req.params.ingredientId);
    if (!ingredientId)
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: 'invalid-ingredient-id' });
    try {
      const entry = await repository.get(session, ingredientId);
      if (!entry) return res.status(404).json({ ok: false, error: 'not-found' });
      return void res.json({ ok: true, entry });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.put('/api/stock/:ingredientId', stockLimiter, async (req, res) => {
    const session = await sessionOf(req);
    if (!session) return res.status(401).json({ ok: false, error: 'invalid-credentials' });
    if (!repository) return unavailable(res);
    const ingredientId = parseIngredientId(req.params.ingredientId);
    if (!ingredientId)
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: 'invalid-ingredient-id' });

    // Structural payload validation (§ 8.3): the business rules (positivity, pairing,
    // bounds) are the CORE's (checkStockQuantityUnit) — applied right after the shape.
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (body.quantity !== undefined && body.quantity !== null && typeof body.quantity !== 'number') {
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: 'invalid-quantity' });
    }
    const unitId = parseUnitId(body.unit_id);
    if (body.unit_id !== undefined && body.unit_id !== null && unitId === undefined) {
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: 'invalid-unit' });
    }
    // The pairing rule lives in the CORE (source unique — § 7.5): the detailed variant
    // yields the stable reason codes the interface translates.
    const coreCode = checkStockQuantityUnitDetailed(body.quantity, unitId ?? null);
    if (coreCode !== null) {
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: coreCode });
    }

    try {
      const entry = await repository.put(session, ingredientId, {
        quantity: body.quantity ?? null,
        unit_id: unitId ?? null,
      });
      return void res.json({ ok: true, entry });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.delete('/api/stock/:ingredientId', stockLimiter, async (req, res) => {
    const session = await sessionOf(req);
    if (!session) return res.status(401).json({ ok: false, error: 'invalid-credentials' });
    if (!repository) return unavailable(res);
    const ingredientId = parseIngredientId(req.params.ingredientId);
    if (!ingredientId)
      return res.status(400).json({ ok: false, error: 'invalid-input', reason: 'invalid-ingredient-id' });
    try {
      await repository.delete(session, ingredientId);
      return void res.status(204).send(); // idempotent (T-4): 204 even when already absent
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}
