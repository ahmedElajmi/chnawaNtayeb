/**
 * Stock entries (lot F1, unified model): one typed business model of what the user's home
 * stock contains — presence first, quantity when it is known. `StockEntry` is the business
 * model only: it knows neither storage nor synchronization (the HLC versions travel in the
 * `StockEnvelope` wrapper types below, a separate contract; the architecture guard keeps
 * both apart). See the F1 functional dossier § 4 and the execution dossier § 4–7.
 *
 * The canonical envelope union (§ 4.2 of the execution dossier) removes every ambiguity of
 * the older card shape: each entry id maps to ONE envelope whose state is decided by the
 * HLC comparison (`version` vs `removed`), never by the declared `state` field alone.
 */

import { ELEMENT_SET_LIMITS, compareVersions, type ElementVersion } from './elementSets';
import { withoutUndefined } from '../shared';

export type StockEntryOrigin = 'manual' | 'photo' | 'import';
export const STOCK_ORIGINS: readonly StockEntryOrigin[] = ['manual', 'photo', 'import'];

/**
 * One stock entry: either a physical item or lot, or a qualitative marker of habitual
 * presence (`permanent`). Absent optional fields mean "not known" — never zero, unlimited
 * or sufficient. No reservation field (B-F1-6 ✅); no HLC/sync field (§ 4 bis).
 */
export interface StockEntry {
  /** Stable, unique among the entries of one stock, immutable (§ 4.4). */
  id: string;
  /** Reference to the catalog's technical ingredient id (never a name or a mutable code). */
  ingredient_id: string;
  /** Absent = presence only (« j'en possède ») — NEVER zero, unlimited or sufficient. */
  quantity?: number;
  /** Required together with `quantity`; stable reference to the unit registry. */
  unit?: string;
  /** Habitual presence marker; allowed only for the E6 categories. */
  permanent?: boolean;
  /** « je n'en ai plus » → present = temporarily exhausted; absent = active
   *  (reactivation = removing the date). Calendar date, E2 (validated 19/11/2026). */
  exhausted_at?: string;
  /** Required: the photo proposes, the user confirms. */
  origin: StockEntryOrigin;
  note?: string;
  /** ISO 8601 instant, set at creation. */
  added_at: string;
}

/** Minimal reference kept on a tombstone (§ 4.2.1 bis): identity of the deleted entry and
 *  its ingredient attachment — enough for the legacy projection aggregation. The business
 *  rules of `StockEntry` NEVER apply to a stub: it is never displayed, counted or exported
 *  as content, and `ingredient_id` is never checked against the catalog (a tombstone may
 *  reference an ingredient deleted from the catalog afterwards — rejecting it would destroy
 *  the tombstone and open a resurrection). */
export interface StockTombstoneStub {
  /** The deleted entry's id — always equal to the envelope key. */
  id: string;
  /** The ingredient the entry was attached to (projection aggregation key). */
  ingredient_id: string;
}

/** One entry as it travels: a typed, non-ambiguous union of the two canonical states. The
 *  semantic authority remains the HLC comparison; a declared `state` contradicting it is
 *  INVALID (rejected by the parser, § 4.2.4). */
export type StockEnvelope =
  | {
      state: 'active';
      /** The full business entry (validated per § 4.5). */
      entry: StockEntry;
      /** HLC version of the last event on the entry. */
      version: ElementVersion;
      /** A superseded deletion, kept when the entry was re-created after deletion
       *  (`version > removed`). Absent = never deleted. */
      removed?: ElementVersion;
    }
  | {
      state: 'tombstoned';
      /** Reference stub only — business data is gone (§ 4.2.1 bis). Absent only in the
       *  defensive legacy case of § 4.2.4 (no stub, non-decodable id): the tombstone still
       *  prevents the resurrection of its id but is excluded from the projection
       *  attribution (signalled anomaly). Nothing the conversion or a deletion produces. */
      stub?: StockTombstoneStub;
      /** HLC version of the deletion. */
      version: ElementVersion;
      /** Canonical equality: identical to `version` (ElementSet rule: exact tie = deleted). */
      removed: ElementVersion;
    };

/** The `stock` section: one envelope per entry id (unique per stock). */
export type StockSection = Record<string, StockEnvelope>;

/** A resolved ingredient reference handed in by the validation context. */
export interface IngredientRef {
  id: string;
  category: string;
}

/** The registry-dependent rules are passed in, never snapshotted in code (§ 4.5): the core
 *  owns the rules, the callers own the registries (one function shared by client and
 *  server, no static list to drift out of sync with the backoffice). */
export interface StockValidationContext {
  /** Is this unit known (labels normalized, case/space-insensitive)? */
  isKnownUnit: (unit: string) => boolean;
  /** Category ids allowed to carry `permanent: true` (§ 15-E6). */
  permanentCategories: ReadonlySet<string>;
  /** The ingredient with its category; null = the id is known to be absent. */
  getIngredient: (ingredientId: string) => IngredientRef | null;
}

/** Volume bounds — starting hypotheses of § 10, confirmed or adjusted by MEASURE during the
 *  lot (E4), never fixed without one. Exceeding a bound is an explicit refusal, never a
 *  silent truncation. */
export const STOCK_LIMITS = {
  /** ACTIVE entries of the whole stock (global cap, unified model). */
  entries: 600,
  /** Tombstones of the whole stock (aligned with the legacy `removed` cap). */
  tombstones: 2000,
  /** Characters of one entry id (§ 5: the worst escaped id stays under the common
   *  1 500-byte guarantee; real `ing_*` ids are never escaped). */
  id: 1000,
  /** Characters of `note` (same bound as the server's existing note cap). */
  note: 300,
  /** Characters of `unit`. */
  unit: 32,
  /** Upper bound of a finite, positive quantity (anti-abuse). */
  quantity: 1_000_000,
} as const;

/** Categories allowed to carry `permanent: true` (§ 15-E6, validated by the chef on
 *  19/11/2026): built-in category ids the backoffice may rename or move but NEVER delete,
 *  so the list stays durable without a registry mechanism. Extension = one line here. */
export const PERMANENT_STOCK_CATEGORIES: readonly string[] = ['spices_condiments', 'grains_pasta', 'canned_pantry'];

/* ------------------------------------------------------------------ */
/* Common identifier guarantees (CLAUDE.md § 8 bis, dossier § 4.4/§ 5)  */
/* ------------------------------------------------------------------ */

const RESERVED_ID = /^__.*__$/;
/** The shared guarantee: never `/`, never `.` or `..` alone, never the reserved
 *  `__…__` pattern, never empty. No other character restriction (e-mails, `guest:` ids,
 *  slugs and dotted ids stay legal). */
export function isLegalEntryId(id: string): boolean {
  if (id.length === 0) return false;
  if (id.includes('/')) return false;
  if (id === '.' || id === '..') return false;
  if (RESERVED_ID.test(id)) return false;
  return true;
}

/** UTF-8 byte length, computed from code points (pure TypeScript, no platform API): the
 *  1 500-byte common guarantee, checked without `TextEncoder` so the same code runs in the
 *  browser and on the server. */
export function utf8Length(id: string): number {
  let bytes = 0;
  for (const ch of id) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** The executed length bound (§ 5, v5): structural rule of an entry and of a stub. */
export function entryIdWithinBounds(id: string): boolean {
  return id.length <= STOCK_LIMITS.id && utf8Length(id) <= 1500;
}

/* ------------------------------------------------------------------ */
/* Deterministic presence-entry ids (§ 5) — injective over all Unicode  */
/* ------------------------------------------------------------------ */

const SAFE_TAIL = /^[A-Za-z0-9_-]+$/;
const ESCAPE_MARKER = '.';
const HEX_WIDTH = 6; // every code point (up to U+10FFFF) fits in 6 hex digits

/**
 * Deterministic presence-entry id: `st_<tail>`. Injective over ALL Unicode strings — the
 * two tail families are disjoint (raw tails never contain the escape marker and never
 * match the reserved pattern; escaped tails contain the marker or are reserved), every
 * code point escapes to a fixed-width 6-hex token, so distinct sources always give
 * distinct ids and `decode ∘ encode` is the identity. Empty sources are refused explicitly;
 * a result beyond the id bound is refused by `entryIdWithinBounds` at validation — never
 * truncated, never silently replaced.
 */
export function presenceEntryId(ingredientId: string): string {
  if (ingredientId.length === 0) {
    throw new Error('presenceEntryId: empty ingredient id');
  }
  const escape = (id: string): string => {
    let out = '';
    // CODE POINTS (`for...of`), and each WHOLE code point escapes: two astral characters
    // sharing a high surrogate (U+1F600 vs U+1F601) never produce the same token.
    for (const ch of id) {
      out += SAFE_TAIL.test(ch) ? ch : ESCAPE_MARKER + (ch.codePointAt(0) ?? 0).toString(16).padStart(HEX_WIDTH, '0');
    }
    return out;
  };
  const tail = SAFE_TAIL.test(ingredientId) && !RESERVED_ID.test(ingredientId) ? ingredientId : escape(ingredientId);
  return `st_${tail}`;
}

/** Round-trip decoder — contract: `decode(location, encode(location, id)) === id` for every
 *  source id. Not a validator: ids reaching this function were produced by
 *  `presenceEntryId`; the section parser validates ids independently. */
export function decodePresenceEntryId(entryId: string): string {
  const prefix = 'st_';
  if (!entryId.startsWith(prefix)) throw new Error('decodePresenceEntryId: wrong prefix');
  const tail = entryId.slice(prefix.length);
  let out = '';
  for (let i = 0; i < tail.length;) {
    if (tail[i] === ESCAPE_MARKER) {
      // Fixed-width token: the marker is always followed by exactly 6 hex digits.
      out += String.fromCodePoint(parseInt(tail.slice(i + 1, i + 1 + HEX_WIDTH), 16));
      i += 1 + HEX_WIDTH;
    } else {
      out += tail[i];
      i += 1;
    }
  }
  return out;
}

/** True when the id is a decodable deterministic presence id. */
export function isDecodablePresenceEntryId(entryId: string): boolean {
  if (!entryId.startsWith('st_')) return false;
  const tail = entryId.slice('st_'.length);
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] === ESCAPE_MARKER) {
      const hex = tail.slice(i + 1, i + 1 + HEX_WIDTH);
      if (hex.length !== HEX_WIDTH || !/^[0-9a-f]{6}$/.test(hex)) return false;
      i += HEX_WIDTH;
    }
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Dates (§ 4.5)                                                       */
/* ------------------------------------------------------------------ */

/** ISO 8601 calendar date, day precision (E2: no time, no timezone). The calendar check
 *  refuses rollovers (2026-02-30 is not a date, Date.parse alone would accept it). */
export const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isCalendarDate = (value: string): boolean => {
  if (!ISO_CALENDAR_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

/** ISO 8601 instant the clients actually write (date + time, optional fraction and zone). */
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

const isIsoInstant = (value: string): boolean => ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));

/* ------------------------------------------------------------------ */
/* Structural entry rules (no registry) + registry rules (§ 4.5)        */
/* ------------------------------------------------------------------ */

/** Detailed structural check of a (quantity, unit) pair — the socle-facing spelling of
 * the same rule `checkStockQuantityUnit` enforces: the two must be present together, the
 * quantity finite and strictly positive and capped, the unit a non-empty string capped.
 * Absence of both means presence only (« j'en possède »); presence of only one is
 * invalid (a unit without a quantity, or a quantity without its unit). */
export function checkStockQuantityUnitDetailed(
  quantity: unknown,
  unit: unknown
): 'invalid-quantity' | 'missing-unit' | 'unexpected-unit' | 'invalid-unit' | null {
  const qAbsent = quantity === undefined || quantity === null;
  const uAbsent = unit === undefined || unit === null;
  if (qAbsent && uAbsent) return null;
  if (!qAbsent) {
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) return 'invalid-quantity';
    if (quantity > STOCK_LIMITS.quantity) return 'invalid-quantity';
    if (uAbsent) return 'missing-unit';
  } else if (!uAbsent) {
    return 'unexpected-unit';
  }
  if (typeof unit !== 'string' || unit.trim().length === 0 || unit.length > STOCK_LIMITS.unit) return 'invalid-unit';
  return null;
}

/** Structural check of a (quantity, unit) pair: the two must be present together, the
 * quantity finite and strictly positive and capped, the unit a non-empty string capped.
 * Absence of both means presence only (« j'en possède »); presence of only one is
 * invalid. Shared by the stock entry model and the MySQL stock socle (Étape B) so the
 * rule lives in one place (source unique). */
export function checkStockQuantityUnit(quantity: unknown, unit: unknown): 'quantity' | 'unit' | null {
  const detailed = checkStockQuantityUnitDetailed(quantity, unit);
  if (detailed === null) return null;
  return detailed === 'invalid-quantity' ? 'quantity' : 'unit';
}

/** Structural check of a business entry (every rule that needs no registry). Returns the
 *  error code when invalid, null when the entry passes. Executed by the parser (reads),
 *  by `validateStockEntry` (writes) and therefore by both the client and the server. */
export function checkStockEntryStructure(entry: StockEntry): string | null {
  if (typeof entry.id !== 'string' || !isLegalEntryId(entry.id) || !entryIdWithinBounds(entry.id)) return 'entry-id';
  if (
    typeof entry.ingredient_id !== 'string' ||
    entry.ingredient_id.length === 0 ||
    entry.ingredient_id.length > ELEMENT_SET_LIMITS.id
  ) {
    return 'ingredient-id';
  }
  if (!STOCK_ORIGINS.includes(entry.origin)) return 'origin';
  if (typeof entry.added_at !== 'string' || !isIsoInstant(entry.added_at)) return 'added-at';
  const quantityUnit = checkStockQuantityUnit(entry.quantity, entry.unit);
  if (quantityUnit !== null) return quantityUnit;
  if (entry.permanent !== undefined && typeof entry.permanent !== 'boolean') return 'permanent';
  if (entry.permanent === true) {
    // A habitual stock carries no quantity (§ 4.2); the retired DLC/DDM properties are
    // stripped by the migration (lot F2-L2-a3, M3) and never re-emitted.
    if (entry.quantity !== undefined || entry.unit !== undefined) return 'permanent';
  }
  if (entry.exhausted_at !== undefined) {
    if (typeof entry.exhausted_at !== 'string' || !isCalendarDate(entry.exhausted_at)) return 'exhausted-at';
    if (entry.permanent !== true) return 'exhausted-at'; // exhausted_at ⇒ permanent
  }
  if (entry.note !== undefined) {
    if (typeof entry.note !== 'string' || entry.note.length > STOCK_LIMITS.note) return 'note';
  }
  return null;
}

/**
 * Every business rule of a stock entry (§ 4.5), written once and shared by the client
 * (live registries) and the server (cached registries, re-read without cache before a
 * refusal). Structural rules run on every envelope; registry rules (unit known, ingredient
 * exists, permanent category) apply to the new or modified envelopes of a push — the
 * already-stored ones were validated when written. Returns the normalized entry (no
 * `undefined` field ever travels: a cleared field is absent).
 */
export function validateStockEntry(entry: StockEntry, ctx: StockValidationContext): Checked<StockEntry> {
  const structural = checkStockEntryStructure(entry);
  if (structural) return { ok: false, error: structural };
  const ingredient = ctx.getIngredient(entry.ingredient_id);
  if (!ingredient) return { ok: false, error: 'unknown-ingredient' };
  if (entry.unit !== undefined && !ctx.isKnownUnit(entry.unit)) return { ok: false, error: 'unknown-unit' };
  if (entry.permanent === true && !ctx.permanentCategories.has(ingredient.category)) {
    return { ok: false, error: 'permanent-category' };
  }
  return { ok: true, value: withoutUndefined(entry) };
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** Result of a LOCAL stock write (toggle add/remove through the repository port): ok, or
 *  refused with a reason the interface translates. A refused write NEVER modifies the
 *  stored state — the refusal happens before anything is persisted, so the server can
 *  never be confronted with a push the local rules already knew was illegal. */
export type StockWriteOutcome = { ok: true } | { ok: false; reason: 'entries-cap' | 'enriched-entry' };

/** True when the entry carries ANY kept optional property (quantity, unit, permanent,
 *  exhausted_at, note): data a bare-presence write must never replace or destroy. The
 *  bare-presence shape is exactly { id, ingredient_id, location, origin, added_at } —
 *  everything else is information the model keeps. */
export function stockEntryIsEnriched(entry: StockEntry): boolean {
  // bare shape = { id, ingredient_id, origin, added_at }
  return (
    entry.quantity !== undefined ||
    entry.unit !== undefined ||
    entry.permanent !== undefined ||
    entry.exhausted_at !== undefined ||
    entry.note !== undefined
  );
}

/** Structural validation of a tombstone stub (§ 4.2.1 bis) — structure ONLY: never the
 *  business rules of `StockEntry`, never a registry or a catalog reference (an ingredient
 *  deleted from the catalog between-whiles stays a legal stub reference). */
export function parseStockTombstoneStub(raw: unknown): StockTombstoneStub | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as { id?: unknown; ingredient_id?: unknown };
  if (typeof shape.id !== 'string' || !isLegalEntryId(shape.id) || !entryIdWithinBounds(shape.id)) return null;
  if (typeof shape.ingredient_id !== 'string' || shape.ingredient_id.length === 0) return null;
  // Extra business fields in a stub are ignored (tolerant parsing, § 4.2.4)
  return { id: shape.id, ingredient_id: shape.ingredient_id };
}

/* ------------------------------------------------------------------ */
/* Canonical envelope state and parsing (§ 4.2, § 4.2.4)                */
/* ------------------------------------------------------------------ */

export type CanonicalState = 'active' | 'tombstoned' | 'invalid';

const parseEnvelopeVersion = (raw: unknown): ElementVersion | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const shape = raw as { physical?: unknown; counter?: unknown; device?: unknown };
  if (typeof shape.physical !== 'number' || !Number.isFinite(shape.physical) || shape.physical <= 0) return null;
  if (typeof shape.counter !== 'number' || !Number.isInteger(shape.counter) || shape.counter < 0) return null;
  if (typeof shape.device !== 'string' || shape.device.length === 0) return null;
  return { physical: shape.physical, counter: shape.counter, device: shape.device };
};

const sameVersion = (a: ElementVersion, b: ElementVersion): boolean =>
  a.physical === b.physical && a.counter === b.counter && a.device === b.device;

/**
 * The canonical state of an envelope, ALWAYS decided by comparing `version` and `removed`
 * (the HLC comparison stays the semantic authority). `invalid` covers the impossible
 * shapes: no complete `entry` and no `stub`, a declared state contradicting the
 * comparison, a tombstone whose `removed` differs from `version`, or a malformed version.
 */
export function envelopeState(raw: unknown): CanonicalState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const shape = raw as { state?: unknown; entry?: unknown; stub?: unknown; version?: unknown; removed?: unknown };
  const version = parseEnvelopeVersion(shape.version);
  if (!version) return 'invalid';
  const removed = shape.removed === undefined ? null : parseEnvelopeVersion(shape.removed);
  if (shape.removed !== undefined && !removed) return 'invalid';
  const hasEntry = shape.entry !== undefined && typeof shape.entry === 'object' && shape.entry !== null;
  const hasStub = shape.stub !== undefined;

  if (hasStub && !hasEntry) {
    // Canonical tombstone: `removed` required and identical to `version`
    if (!removed || !sameVersion(removed, version)) return 'invalid';
    if (shape.state !== undefined && shape.state !== 'tombstoned') return 'invalid';
    return 'tombstoned';
  }
  if (!hasEntry && !hasStub) {
    // A shape with no entry and no stub can only be a tombstone whose business data was
    // stripped: the canonical equality `removed == version` is required (the parser then
    // re-derives the stub from a decodable key, or keeps it defensively — § 4.2.4).
    if (!removed || !sameVersion(removed, version)) return 'invalid';
    if (shape.state !== undefined && shape.state !== 'tombstoned') return 'invalid';
    return 'tombstoned';
  }
  if (hasEntry && !hasStub) {
    if (!removed) {
      if (shape.state !== undefined && shape.state !== 'active') return 'invalid';
      return 'active';
    }
    // `entry` present with a `removed`: re-creation when version > removed,
    // otherwise the deletion won (the merge canonicalizes it to a stub tombstone)
    const comparison = compareVersions(version, removed);
    if (comparison > 0) {
      if (shape.state !== undefined && shape.state !== 'active') return 'invalid';
      return 'active';
    }
    if (shape.state !== undefined && shape.state !== 'tombstoned') return 'invalid';
    return 'tombstoned';
  }
  return 'invalid';
}

const parseEnvelopeEntry = (raw: unknown): StockEntry | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const present = (value: unknown): boolean => value !== undefined && value !== null;
  const candidate: StockEntry = {
    id: entry.id,
    ingredient_id: entry.ingredient_id,
    origin: entry.origin,
    added_at: entry.added_at,
  } as StockEntry;
  if (present(entry.quantity)) candidate.quantity = entry.quantity as number;
  if (present(entry.unit)) candidate.unit = entry.unit as string;
  if (present(entry.permanent)) candidate.permanent = entry.permanent as boolean;
  if (present(entry.exhausted_at)) candidate.exhausted_at = entry.exhausted_at as string;
  if (present(entry.note)) candidate.note = entry.note as string;
  return checkStockEntryStructure(candidate) === null ? candidate : null;
};

/** Builds one canonical envelope from already-valid parts (never half-formed). */
export const activeEnvelope = (
  entry: StockEntry,
  version: ElementVersion,
  removed?: ElementVersion
): StockEnvelope => ({ state: 'active', entry, version, ...(removed ? { removed } : {}) });

export const tombstoneEnvelope = (stub: StockTombstoneStub, version: ElementVersion): StockEnvelope => ({
  state: 'tombstoned',
  stub,
  version,
  removed: version,
});

/** The ACTIVE bare-presence envelope of the deterministic key, at the given version:
 *  created by a toggle or a legacy conversion (no invented quantity; `added_at` = the
 *  version's own date). */
/** The ACTIVE bare-presence envelope of the deterministic key, at the given version:
 * created by a toggle (no invented quantity; `added_at` = the version's own date). */
export const presenceEnvelope = (ingredientId: string, version: ElementVersion): StockEnvelope =>
  activeEnvelope(
    {
      id: presenceEntryId(ingredientId),
      ingredient_id: ingredientId,
      origin: 'manual',
      added_at: isoFromPhysical(version.physical),
    },
    version
  );

const isoFromPhysical = (physical: number): string => new Date(physical).toISOString();

/** The canonical tombstone branch of the envelope union. */
export type StockTombstoneEnvelope = Extract<StockEnvelope, { state: 'tombstoned' }>;

/** The stub of a tombstone, derived when possible (§ 4.2.1 bis): the stub travels with the
 *  tombstone; when absent, a deterministic id (`st_<location>_<ingredient>`) is re-derived
 *  EXACTLY from the key — nothing invented, the key IS the data. Returns null for the
 *  defensive case (no stub, non-decodable id): the tombstone stays valid but is excluded
 *  from the projection attribution (signalled anomaly). */
/** The stub of a tombstone, derived when possible (§ 4.2.1 bis): the stub travels with the
 * tombstone; when absent, a deterministic id (`st_<ingredient>`) is re-derived EXACTLY from
 * the key — nothing invented, the key IS the data. Returns null for the defensive case (no
 * stub, non-decodable id): the tombstone stays valid but is excluded from the projection
 * attribution (signalled anomaly). */
export function stubOfTombstone(envelope: StockTombstoneEnvelope, key: string): StockTombstoneStub | null {
  if (envelope.stub) return envelope.stub;
  if (isDecodablePresenceEntryId(key)) {
    return { id: key, ingredient_id: decodePresenceEntryId(key) };
  }
  return null;
}

function parseStockEnvelope(key: string, raw: unknown): StockEnvelope | null {
  const state = envelopeState(raw);
  if (state === 'invalid') return null;
  const shape = raw as { entry?: unknown; stub?: unknown; version?: unknown; removed?: unknown };
  const version = parseEnvelopeVersion(shape.version) as ElementVersion;
  if (state === 'active') {
    const entry = parseEnvelopeEntry(shape.entry);
    // Identity invariant (post-validation guarantee): the entry's id IS the key
    if (!entry || entry.id !== key) return null;
    return activeEnvelope(entry, version, shape.removed as ElementVersion | undefined);
  }
  // Tombstone: the canonical stub travels with it; when absent, a decodable key re-derives
  // it later (§ 4.2.1 bis) and a non-decodable key stays a valid stub-less tombstone
  if (shape.stub !== undefined) {
    const stub = parseStockTombstoneStub(shape.stub);
    if (!stub || stub.id !== key) return null;
    return { state: 'tombstoned', stub, version, removed: shape.removed as ElementVersion };
  }
  return { state: 'tombstoned', version, removed: shape.removed as ElementVersion };
}

/** Tolerant per-envelope read of a raw section: one malformed envelope is dropped, the
 *  valid envelopes of the same section are kept (read tolerance, never a `undefined`
 *  toward the display). The section itself is refused (null) when it is not a plain object.
 *  Shared by the bounded and unbounded readers — the volume policy is applied by the
 *  caller, never here. */
function parseStockEnvelopes(raw: unknown): StockSection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stock: StockSection = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const envelope = parseStockEnvelope(key, value);
    if (envelope) stock[key] = envelope;
  }
  return stock;
}

/**
 * Reads a `stock` section coming from OUTSIDE the device (server payload, server-adoption
 * path): TOLERANT per envelope and bounded — the section is refused (null) when a volume
 * cap is exceeded (explicit refusal, never a silent truncation — § 4.2.4). The admission
 * policy stays the reference protection for external data.
 */
export function parseStockSection(raw: unknown): StockSection | null {
  const stock = parseStockEnvelopes(raw);
  return stock && withinStockCaps(stock) ? stock : null;
}

/**
 * Reads a `stock` section that THIS device persisted itself (own stored document, backup
 * restore — lot F1 A4, chef decision AR-1 option α): the volume bounds are an ADMISSION
 * policy (the server refuses an out-of-caps push; the client refuses an out-of-caps server
 * adoption), NOT a filter of the device's own state. Re-reading or restoring what the user
 * already holds must never silently drop entries: the whole section is read as persisted
 * (malformed envelopes are still dropped individually — corruption handling, unchanged).
 * The explicit refusal keeps happening at the sources that own it (server caps B1a–B1d,
 * `mergeStock` adoption), so a large local state simply stays pending instead of vanishing.
 */
export function parseStockSectionUnbounded(raw: unknown): StockSection | null {
  return parseStockEnvelopes(raw);
}

/**
 * Migration M3 (lot F2-L2-a3, chef decision: complete removal of the DLC/DDM model):
 * removes EXACTLY the retired `expires_at`/`expiry_type` properties from the raw stock
 * section — nothing else is touched (every other field of every entry, all versions,
 * tombstones and stubs travel verbatim). The authentication-session expirations are a
 * different notion and are never in scope of a stock section. The F1 semantics of
 * `permanent` and `exhausted_at` are preserved unchanged (C6): exhaustion stays a
 * voluntary state on a habitual entry, never a date-based rule.
 *
 * Re-runnable without damage: a section without those properties travels unchanged
 * (same reference when nothing changed). Applied on the server at the merge base and on
 * any adoption path; combined with the parsers (which only copy known fields), a pushed
 * or restored entry can never re-emit the retired properties — old documents are cleaned
 * at the next write, and a never-pushed dormant document keeps its data until then
 * (never lost, never re-emitted).
 */
export function stripRetiredExpiryProperties(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const envelope = value as Record<string, unknown>;
      const entry = envelope.entry;
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const shape = entry as Record<string, unknown>;
        if ('expires_at' in shape || 'expiry_type' in shape) {
          const cleaned: Record<string, unknown> = {};
          for (const [field, fielded] of Object.entries(shape)) {
            if (field !== 'expires_at' && field !== 'expiry_type') cleaned[field] = fielded;
          }
          next[key] = { ...envelope, entry: cleaned };
          changed = true;
          continue;
        }
      }
    }
    next[key] = value;
  }
  return changed ? next : raw;
}

/**
 * Strict read of a `stock` section pushed by a client: EVERY envelope must be valid (a
 * push is never partially applied — one invalid envelope refuses the whole push with a
 * 400, non-destructive) and the caps must hold. Null when refused.
 */
export function readStockSection(raw: unknown): StockSection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stock: StockSection = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const envelope = parseStockEnvelope(key, value);
    if (!envelope) return null;
    stock[key] = envelope;
  }
  return withinStockCaps(stock) ? stock : null;
}

/** Volume counts of a section (§ 10): ACTIVE entries of the whole stock and tombstones. */
export function stockSectionCounts(stock: StockSection): { active: number; tombstones: number } {
  let active = 0;
  let tombstones = 0;
  for (const envelope of Object.values(stock)) {
    if (envelope.state === 'active') active += 1;
    else tombstones += 1;
  }
  return { active, tombstones };
}

/** True when the ACTIVE entries of the whole stock stay within the global cap (§ 10,
 * unified model: one cap for the whole stock). The tombstone bound is deliberately NOT
 * part of the local write guard: a re-add replaces the tombstone at the same key, so only
 * an out-of-caps push could reach it — refusing removals because of old tombstones would
 * brick the interface. */
export function stockWithinEntriesCap(stock: StockSection): boolean {
  let active = 0;
  for (const envelope of Object.values(stock)) {
    if (envelope.state === 'active') active += 1;
  }
  return active <= STOCK_LIMITS.entries;
}

/** True when the section respects every volume bound (§ 10). */
export function withinStockCaps(stock: StockSection): boolean {
  const counts = stockSectionCounts(stock);
  return counts.active <= STOCK_LIMITS.entries && counts.tombstones <= STOCK_LIMITS.tombstones;
}

/* ------------------------------------------------------------------ */
/* Merge (§ 4.2.2, § 4.2.2 bis, § 4.2.2 ter)                            */
/* ------------------------------------------------------------------ */

const serialized = (value: unknown): string => JSON.stringify(value);

/** The deterministic total order of two valid envelopes of the same key at equal
 *  versions: the serialized entry first (§ 4.2.2 bis — the lexicographically smaller entry
 *  wins), then the serialized superseded `removed` (absent = empty). Commutative and
 *  associative: the result is a function of the pair, never of the merge order. */
const envelopeOrderKey = (envelope: StockEnvelope): string =>
  envelope.state === 'active'
    ? `${serialized(envelope.entry)}|${envelope.removed ? serialized(envelope.removed) : ''}`
    : `${serialized(envelope.stub ?? '')}|${serialized(envelope.removed)}`;

/**
 * Merges two stock sections: per id, the envelopes reconcile by HLC version (commutative,
 * associative, idempotent — demonstrated by tests, tombstones included). Whole writes
 * only: a winning envelope replaces the loser entirely, no field fusion, no `undefined`.
 * Every input envelope must already be valid (parsed and, for the merge path, validated):
 * an invalid candidate never reaches this function and can never win (§ 4.5).
 */
export function mergeStockSections(a: StockSection, b: StockSection): StockSection {
  const merged: StockSection = { ...a };
  for (const [key, incoming] of Object.entries(b)) {
    const current = merged[key];
    merged[key] = current ? mergeTwoEnvelopes(current, incoming) : incoming;
  }
  return merged;
}

function mergeTwoEnvelopes(a: StockEnvelope, b: StockEnvelope): StockEnvelope {
  if (a.state === 'active' && b.state === 'active') {
    const comparison = compareVersions(a.version, b.version);
    if (comparison > 0) return a;
    if (comparison < 0) return b;
    // Equal versions: identical order keys = idempotence; otherwise a deterministic,
    // commutative tie-break (a data anomaly, signalled in the report, never silent).
    // An exact tie NEVER lets an active envelope win against a deletion — but both are
    // active here, so the lexicographic rule applies (§ 4.2.2 bis).
    return envelopeOrderKey(a) <= envelopeOrderKey(b) ? a : b;
  }
  if (a.state === 'tombstoned' && b.state === 'tombstoned') {
    const comparison = compareVersions(a.version, b.version);
    if (comparison > 0) return a;
    if (comparison < 0) return b;
    // Equal deletion versions: identical stubs = idempotence; different stubs (anomaly) =
    // deterministic tie-break on the serialized stub (absent = empty string, § 4.2.2 ter)
    return envelopeOrderKey(a) <= envelopeOrderKey(b) ? a : b;
  }
  // active vs tombstoned: the HLC comparison decides; an exact tie = deleted (the
  // suppression always wins, the lexicographic rule never applies here)
  const active = a.state === 'active' ? a : b;
  const tombstone = a.state === 'tombstoned' ? a : b;
  return compareVersions(active.version, tombstone.version) > 0 ? active : tombstone;
}

/**
 * Drops the tombstones older than the retention duration (ms); 0 or less = never purge.
 * The purge never touches an ACTIVE envelope (§ 4.2.3).
 */
export function purgeStockTombstones(stock: StockSection, retentionMs: number, nowMs: number): StockSection {
  if (retentionMs <= 0) return stock;
  const cutoff = nowMs - retentionMs;
  const next: StockSection = {};
  let changed = false;
  for (const [key, envelope] of Object.entries(stock)) {
    if (envelope.state === 'tombstoned' && envelope.version.physical <= cutoff) {
      changed = true;
      continue;
    }
    next[key] = envelope;
  }
  return changed ? next : stock;
}

/* ------------------------------------------------------------------ */
/* Derived presence (§ 6.1)                                             */
/* ------------------------------------------------------------------ */

/** The ingredient ids whose presence is derived from the stock: the ACTIVE envelopes
 * except the permanently exhausted ones (`permanent` + `exhausted_at`). Deduplicated in
 * the map's insertion order. */
export function stockDerivedPresence(stock: StockSection): string[] {
  const seen = new Set<string>();
  for (const envelope of Object.values(stock)) {
    if (envelope.state !== 'active') continue;
    if (envelope.entry.permanent === true && envelope.entry.exhausted_at !== undefined) continue;
    seen.add(envelope.entry.ingredient_id);
  }
  return [...seen];
}

/**
 * The entry ONE removal action targets (E3, validated 19/11/2026): the deterministic
 * presence entry first; otherwise the ACTIVE entry of the ingredient with the newest
 * `added_at`, ties broken by the lexicographically smallest id (stable). Null when the
 * ingredient holds no ACTIVE entry (the next action then creates one).
 */
export function stockRemovalTarget(stock: StockSection, ingredientId: string): string | null {
  const deterministic = presenceEntryId(ingredientId);
  const at = stock[deterministic];
  if (at?.state === 'active') return deterministic;
  let target: { key: string; addedAt: string } | null = null;
  for (const [key, envelope] of Object.entries(stock)) {
    if (envelope.state !== 'active') continue;
    const candidate = envelope.entry;
    if (candidate.ingredient_id !== ingredientId) continue;
    if (!target || candidate.added_at > target.addedAt || (candidate.added_at === target.addedAt && key < target.key)) {
      target = { key, addedAt: candidate.added_at };
    }
  }
  return target?.key ?? null;
}

/** The canonical tombstone that replaces one ACTIVE envelope at a deletion (the stub is
 * written from the real entry — never guessed, § 4.2.1 bis). */
export function tombstonedFromEntry(envelope: StockEnvelope, version: ElementVersion): StockEnvelope {
  if (envelope.state !== 'active') return envelope;
  return tombstoneEnvelope({ id: envelope.entry.id, ingredient_id: envelope.entry.ingredient_id }, version);
}

/**
 * Tombstones EVERY ACTIVE envelope of the stock with the given version: the explicit
 * global clear (`clearStock`), distinct from a single removal (E3). Pure: the version is
 * injected, the same stock always gives the same result. Returns the same reference when
 * the stock holds nothing active.
 */
export function tombstoneAllEntries(stock: StockSection, version: ElementVersion): StockSection {
  let changed = false;
  const next: StockSection = {};
  for (const [key, envelope] of Object.entries(stock)) {
    if (envelope.state === 'active') {
      changed = true;
      next[key] = tombstonedFromEntry(envelope, version);
      continue;
    }
    next[key] = envelope;
  }
  return changed ? next : stock;
}
