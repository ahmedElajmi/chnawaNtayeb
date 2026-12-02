import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { compareVersions } from './elementSets';
import {
  ISO_CALENDAR_DATE,
  PERMANENT_STOCK_CATEGORIES,
  STOCK_LIMITS,
  activeEnvelope,
  checkStockEntryStructure,
  decodePresenceEntryId,
  envelopeState,
  entryIdWithinBounds,
  isCalendarDate,
  isDecodablePresenceEntryId,
  mergeStockSections,
  parseStockSection,
  parseStockTombstoneStub,
  presenceEntryId,
  purgeStockTombstones,
  readStockSection,
  parseStockSectionUnbounded,
  stripRetiredExpiryProperties,
  stubOfTombstone,
  stockDerivedPresence,
  stockRemovalTarget,
  stockEntryIsEnriched,
  stockWithinEntriesCap,
  presenceEnvelope,
  tombstoneEnvelope,
  stockSectionCounts,
  tombstonedFromEntry,
  tombstoneAllEntries,
  utf8Length,
  validateStockEntry,
  withinStockCaps,
  type StockEntry,
  type StockEnvelope,
  type StockSection,
  type StockValidationContext,
} from './index';
import type { ElementVersion } from './elementSets';

/* ------------------------------------------------------------------ */
/* Helpers */
/* ------------------------------------------------------------------ */

const ver = (physical: number, device = 'd1', counter = 0): ElementVersion => ({ physical, counter, device });

const entry = (overrides: Partial<StockEntry> = {}): StockEntry => ({
  id: 'st_ing1',
  ingredient_id: 'ing1',
  origin: 'manual',
  added_at: '2026-01-01T10:00:00Z',
  ...overrides,
});

/** The live registries of the tests: every unit known, every ingredient in 'vegetables'
 * except the ones listed as unknown; the permanent category list is the core constant. */
const makeCtx = (overrides: Partial<StockValidationContext> = {}): StockValidationContext => ({
  isKnownUnit: () => true,
  permanentCategories: new Set(PERMANENT_STOCK_CATEGORIES),
  getIngredient: () => ({ id: 'ing1', category: 'vegetables' }),
  ...overrides,
});

const active = (
  overrides: Partial<StockEntry> & { id?: string },
  version: ElementVersion,
  removed?: ElementVersion
): StockEnvelope => ({
  state: 'active',
  entry: entry(overrides as Partial<StockEntry>),
  version,
  ...(removed ? { removed } : {}),
});

const tomb = (key: string, ingredientId: string, version: ElementVersion): StockEnvelope => ({
  state: 'tombstoned',
  stub: { id: key, ingredient_id: ingredientId },
  version,
  removed: version,
});

/* ------------------------------------------------------------------ */
/* § 4.5 — validation: structural rules (no registry) */
/* ------------------------------------------------------------------ */

describe('checkStockEntryStructure (structural rules, no registry)', () => {
  it('accepts a bare presence entry (no quantity: presence only)', () => {
    expect(checkStockEntryStructure(entry())).toBeNull();
  });

  it('accepts a quantity with its unit, positive, finite, bounded', () => {
    expect(checkStockEntryStructure(entry({ quantity: 250, unit: 'g' }))).toBeNull();
  });

  it('requires quantity and unit together', () => {
    expect(checkStockEntryStructure(entry({ quantity: 2 }))).toBe('unit');
    expect(checkStockEntryStructure(entry({ unit: 'kg' }))).toBe('unit');
  });

  it('refuses a zero, negative, infinite or oversized quantity', () => {
    expect(checkStockEntryStructure(entry({ quantity: 0, unit: 'g' }))).toBe('quantity');
    expect(checkStockEntryStructure(entry({ quantity: -1, unit: 'g' }))).toBe('quantity');
    expect(checkStockEntryStructure(entry({ quantity: Number.POSITIVE_INFINITY, unit: 'g' }))).toBe('quantity');
    expect(checkStockEntryStructure(entry({ quantity: STOCK_LIMITS.quantity + 1, unit: 'g' }))).toBe('quantity');
  });

  it('keeps a legacy persisted entry valid and the parsers drop the retired properties', () => {
    // Old documents (written before lot F2-L2-a3) keep parsing: the properties are simply
    // not copied — never rejected, never re-emitted (chef decision: complete removal).
    const legacy = {
      ...entry(),
      expires_at: '2026-02-01',
      expiry_type: 'DDM',
    } as unknown as StockEntry;
    expect(checkStockEntryStructure(legacy)).toBeNull();
  });

  it('forbids quantity and unit on a permanent entry (DLC/DDM retired)', () => {
    expect(checkStockEntryStructure(entry({ permanent: true, quantity: 1, unit: 'g' }))).toBe('permanent');
    expect(checkStockEntryStructure(entry({ permanent: true }))).toBeNull();
  });

  it('requires exhausted_at to be a calendar date and to imply permanent', () => {
    expect(checkStockEntryStructure(entry({ exhausted_at: '2026-01-15' }))).toBe('exhausted-at');
    expect(checkStockEntryStructure(entry({ permanent: true, exhausted_at: '2026-01-15' }))).toBeNull();
    expect(checkStockEntryStructure(entry({ permanent: true, exhausted_at: '2026-01-15T10:00:00Z' }))).toBe(
      'exhausted-at'
    );
  });

  it('validates the common identifier guarantee on the entry id', () => {
    expect(checkStockEntryStructure(entry({ id: '' }))).toBe('entry-id');
    expect(checkStockEntryStructure(entry({ id: 'a/b' }))).toBe('entry-id');
    expect(checkStockEntryStructure(entry({ id: '.' }))).toBe('entry-id');
    expect(checkStockEntryStructure(entry({ id: '..' }))).toBe('entry-id');
    expect(checkStockEntryStructure(entry({ id: '__x__' }))).toBe('entry-id');
    // The executed length bound (§ 5, v5): no truncation, an explicit refusal
    expect(checkStockEntryStructure(entry({ id: 'a'.repeat(STOCK_LIMITS.id + 1) }))).toBe('entry-id');
    // Dotted, guest-style and long-but-bounded ids stay legal (no other restriction)
    expect(checkStockEntryStructure(entry({ id: '...hidden' }))).toBeNull();
    expect(checkStockEntryStructure(entry({ id: 'guest:abc' }))).toBeNull();
    expect(checkStockEntryStructure(entry({ id: 'a'.repeat(STOCK_LIMITS.id) }))).toBeNull();
  });

  it('enforces the 1 500-byte guarantee on multibyte ids', () => {
    const multibyte = 'é'.repeat(750); // 1 500 bytes, 750 characters
    expect(utf8Length(multibyte)).toBe(1500);
    expect(entryIdWithinBounds(multibyte)).toBe(true);
    expect(entryIdWithinBounds('é'.repeat(751))).toBe(false);
  });

  it('requires an origin among three and a valid added_at', () => {
    expect(checkStockEntryStructure(entry({ origin: 'photo' }))).toBeNull();
    expect(checkStockEntryStructure(entry({ origin: 'import' }))).toBeNull();
    expect(checkStockEntryStructure(entry({ origin: 'generated' as never }))).toBe('origin');
    expect(checkStockEntryStructure(entry({ added_at: 'not-a-date' }))).toBe('added-at');
    expect(checkStockEntryStructure(entry({ added_at: '2026-01-01' }))).toBe('added-at');
  });

  it('caps the note length', () => {
    expect(checkStockEntryStructure(entry({ note: 'x'.repeat(STOCK_LIMITS.note) }))).toBeNull();
    expect(checkStockEntryStructure(entry({ note: 'x'.repeat(STOCK_LIMITS.note + 1) }))).toBe('note');
  });
});

/* ------------------------------------------------------------------ */
/* § 4.5 — validation: registry rules (context passed in, no snapshot) */
/* ------------------------------------------------------------------ */

describe('validateStockEntry (registry rules via the context)', () => {
  it('refuses an ingredient the context does not know', () => {
    const result = validateStockEntry(entry(), makeCtx({ getIngredient: () => null }));
    expect(result).toEqual({ ok: false, error: 'unknown-ingredient' });
  });

  it('refuses a unit the context does not know', () => {
    const result = validateStockEntry(
      entry({ quantity: 2, unit: 'sacks' }),
      makeCtx({ isKnownUnit: (unit) => unit !== 'sacks' })
    );
    expect(result).toEqual({ ok: false, error: 'unknown-unit' });
  });

  it('allows permanent only for the configured categories (E6, real category of the catalog)', () => {
    const ok = validateStockEntry(
      entry({ permanent: true }),
      makeCtx({ getIngredient: () => ({ id: 'ing1', category: 'canned_pantry' }) })
    );
    expect(ok).toEqual({ ok: true, value: { ...entry(), permanent: true } });
    const refused = validateStockEntry(
      entry({ permanent: true }),
      makeCtx({ getIngredient: () => ({ id: 'ing1', category: 'vegetables' }) })
    );
    expect(refused).toEqual({ ok: false, error: 'permanent-category' });
  });

  it('never applies the business rules to a stub (an ingredient absent from the catalog is legal)', () => {
    // parseStockTombstoneStub knows no registry at all: a deleted catalog ingredient stays legal
    expect(parseStockTombstoneStub({ id: 'st_gone', ingredient_id: 'gone' })).toEqual({
      id: 'st_gone',
      ingredient_id: 'gone',
    });
  });

  it('normalizes the entry: a cleared field is absent, never undefined', () => {
    const raw = { ...entry({ quantity: 3, unit: 'g' }), note: undefined };
    const result = validateStockEntry(raw, makeCtx());
    expect(result.ok).toBe(true);
    if (result.ok) expect(Object.keys(result.value)).not.toContain('note');
  });
});

/* ------------------------------------------------------------------ */
/* § 4.2 / § 4.2.1 — the typed union and its six rows */
/* ------------------------------------------------------------------ */

describe('envelopeState (canonical union, HLC comparison is the authority)', () => {
  it('row 1: entry, no removed → ACTIVE', () => {
    expect(envelopeState({ state: 'active', entry: entry(), version: ver(100) })).toBe('active');
  });

  it('row 2: entry + removed, version > removed → ACTIVE (re-creation)', () => {
    expect(envelopeState({ state: 'active', entry: entry(), version: ver(200), removed: ver(100) })).toBe('active');
  });

  it('row 3: entry + removed, version ≤ removed → TOMBSTONED (merge canonicalizes)', () => {
    expect(envelopeState({ entry: entry(), version: ver(100), removed: ver(100) })).toBe('tombstoned');
    expect(envelopeState({ entry: entry(), version: ver(50), removed: ver(100) })).toBe('tombstoned');
  });

  it('row 4: stub + removed == version → canonical TOMBSTONED', () => {
    expect(
      envelopeState({
        state: 'tombstoned',
        stub: { id: 'k', ingredient_id: 'ing1' },
        version: ver(100),
        removed: ver(100),
      })
    ).toBe('tombstoned');
  });

  it('row 5: neither a complete entry nor a stub, and no canonical removal → INVALID', () => {
    expect(envelopeState({ version: ver(100) })).toBe('invalid');
    expect(envelopeState({ state: 'active', version: ver(100) })).toBe('invalid');
    // A shape with no entry and no stub but a canonical removal is a stripped tombstone
    expect(envelopeState({ state: 'tombstoned', version: ver(100), removed: ver(100) })).toBe('tombstoned');
    // ...but a non-canonical removal or a contradictory declared state stays INVALID
    expect(envelopeState({ state: 'tombstoned', version: ver(200), removed: ver(100) })).toBe('invalid');
    expect(envelopeState({ state: 'active', version: ver(100), removed: ver(100) })).toBe('invalid');
  });

  it('row 6: a declared state contradicted by the comparison is INVALID', () => {
    expect(envelopeState({ state: 'active', entry: entry(), version: ver(100), removed: ver(100) })).toBe('invalid');
    expect(
      envelopeState({
        state: 'active',
        stub: { id: 'k', ingredient_id: 'ing1' },
        version: ver(100),
        removed: ver(100),
      })
    ).toBe('invalid');
    expect(envelopeState({ state: 'tombstoned', entry: entry(), version: ver(200), removed: ver(100) })).toBe(
      'invalid'
    );
  });

  it('a tombstone whose removed differs from its version is INVALID', () => {
    expect(
      envelopeState({
        state: 'tombstoned',
        stub: { id: 'k', ingredient_id: 'ing1' },
        version: ver(200),
        removed: ver(100),
      })
    ).toBe('invalid');
  });

  it('a malformed version is INVALID', () => {
    expect(envelopeState({ state: 'active', entry: entry(), version: { physical: 0, counter: 0, device: 'd' } })).toBe(
      'invalid'
    );
    expect(
      envelopeState({ state: 'active', entry: entry(), version: { physical: 10, counter: -1, device: 'd' } })
    ).toBe('invalid');
    expect(envelopeState({ state: 'active', entry: entry(), version: { physical: 10, counter: 0, device: '' } })).toBe(
      'invalid'
    );
  });
});

/* ------------------------------------------------------------------ */
/* § 4.2.4 — parsers (tolerant read, strict push, identity invariant) */
/* ------------------------------------------------------------------ */

describe('parseStockSection (tolerant read) and readStockSection (strict push)', () => {
  it('keeps the valid envelopes of a section that also holds malformed ones', () => {
    const parsed = parseStockSection({
      st_ing1: active({ id: 'st_ing1' }, ver(100)),
      broken: { state: 'active', version: ver(5) }, // no entry
      st_ing9: active({ id: 'other-id' }, ver(5)), // identity ≠ key
    });
    expect(parsed && Object.keys(parsed)).toEqual(['st_ing1']);
  });

  it('refuses a whole section over a cap (explicit refusal, never a truncation)', () => {
    const over: StockSection = {};
    for (let i = 0; i <= STOCK_LIMITS.entries; i++) {
      over[`st_i${i}`] = active({ id: `st_i${i}`, ingredient_id: `i${i}` }, ver(100 + i));
    }
    expect(parseStockSection(over)).toBeNull();
    expect(readStockSection(over)).toBeNull();
  });

  it('counts the tombstones of the whole stock against their cap', () => {
    const stock: StockSection = {};
    for (let i = 0; i <= STOCK_LIMITS.tombstones; i++) {
      const key = `st_t${i}`;
      stock[key] = tomb(key, `t${i}`, ver(100 + i));
    }
    expect(withinStockCaps(stock)).toBe(false);
    expect(stockSectionCounts(stock).tombstones).toBe(STOCK_LIMITS.tombstones + 1);
  });

  it('the strict read refuses the whole push when one envelope is invalid', () => {
    const mixed = {
      st_ing1: active({ id: 'st_ing1' }, ver(100)),
      bad: {
        state: 'tombstoned',
        stub: { id: 'bad', ingredient_id: 'x' },
        version: ver(9),
        removed: ver(5),
      },
    };
    expect(readStockSection(mixed)).toBeNull();
    expect(Object.keys(parseStockSection(mixed) ?? {})).toEqual(['st_ing1']);
  });

  it('ignores an extra business field in a stub (tolerant parsing)', () => {
    const parsed = parseStockSection({
      st_ing3: {
        state: 'tombstoned',
        stub: { id: 'st_ing3', ingredient_id: 'ing3', quantity: 4, origin: 'manual' },
        version: ver(10),
        removed: ver(10),
      },
    });
    expect(parsed?.st_ing3).toEqual({
      state: 'tombstoned',
      stub: { id: 'st_ing3', ingredient_id: 'ing3' },
      version: ver(10),
      removed: ver(10),
    });
  });

  it('derives the stub of a stub-less tombstone from a decodable deterministic id', () => {
    const key = presenceEntryId('ing7');
    const parsed = parseStockSection({ [key]: { state: 'tombstoned', version: ver(10), removed: ver(10) } });
    expect(parsed?.[key]).toEqual({ state: 'tombstoned', version: ver(10), removed: ver(10) });
    expect(stubOfTombstone(parsed![key] as never, key)).toEqual({
      id: key,
      ingredient_id: 'ing7',
    });
  });

  it('keeps a stub-less tombstone with a non-decodable id (defensive case, excluded from attribution)', () => {
    const key = 'stock_lq3x9k_4f2a'; // createId shape: never decodable
    const parsed = parseStockSection({ [key]: { state: 'tombstoned', version: ver(10), removed: ver(10) } });
    expect(parsed?.[key]).toEqual({ state: 'tombstoned', version: ver(10), removed: ver(10) });
    expect(stubOfTombstone(parsed![key] as never, key)).toBeNull();
  });

  it('refuses an entry whose id contradicts its key (identity invariant)', () => {
    const strict = readStockSection({ st_ing1: active({ id: 'st_ing2' }, ver(100)) });
    expect(strict).toBeNull();
    expect(
      readStockSection({
        key: {
          state: 'tombstoned',
          stub: { id: 'other', ingredient_id: 'x' },
          version: ver(1),
          removed: ver(1),
        },
      })
    ).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* § 4.2.2 / bis / ter — merge: four issues and the equal-version table */
/* ------------------------------------------------------------------ */

describe('mergeStockSections (commutative, associative, idempotent)', () => {
  const A = ver(100, 'a');
  const B = ver(200, 'b');
  const key = 'st_ing1';
  const enriched = entry({ id: key, quantity: 250, unit: 'g', note: 'fraîche' });
  const bare = entry({ id: key });

  it('ACTIVE vs ACTIVE: the newest version wins, whole write', () => {
    const merged = mergeStockSections(
      { [key]: active({ id: key }, A) },
      { [key]: { state: 'active', entry: enriched, version: B } }
    );
    expect(merged[key]).toEqual({ state: 'active', entry: enriched, version: B });
  });

  it('ACTIVE vs TOMBSTONED: the HLC comparison decides, an exact tie = deleted', () => {
    const deleted = tomb(key, 'ing1', B);
    expect(mergeStockSections({ [key]: active({ id: key }, A) }, { [key]: deleted })[key]).toEqual(deleted);
    expect(mergeStockSections({ [key]: active({ id: key }, B) }, { [key]: tomb(key, 'ing1', A) })[key]).toEqual(
      active({ id: key }, B)
    );
    // Exact tie: the deletion always wins (the lexicographic rule never applies here)
    expect(mergeStockSections({ [key]: active({ id: key }, A) }, { [key]: tomb(key, 'ing1', A) })[key]).toEqual(
      tomb(key, 'ing1', A)
    );
  });

  it('TOMBSTONED vs TOMBSTONED: the newest wins with its stub', () => {
    const older = tomb(key, 'ing1', A);
    const newer = {
      state: 'tombstoned' as const,
      stub: { id: key, ingredient_id: 'other' },
      version: B,
      removed: B,
    };
    const merged = mergeStockSections({ [key]: older }, { [key]: newer });
    expect(merged[key]).toEqual(newer);
  });

  it('equal versions: identical contents = idempotence', () => {
    const left = { [key]: active({ id: key }, A) };
    const right = { [key]: active({ id: key }, A) };
    expect(mergeStockSections(left, right)).toEqual(left);
    expect(mergeStockSections(right, left)).toEqual(left);
  });

  it('equal versions, different ACTIVE contents: deterministic commutative tie-break', () => {
    const left = { [key]: { state: 'active' as const, entry: bare, version: A } };
    const right = { [key]: { state: 'active' as const, entry: enriched, version: A } };
    const ab = mergeStockSections(left, right);
    const ba = mergeStockSections(right, left);
    expect(ab).toEqual(ba); // the same issue in both orders
    // The lexicographically smaller serialized entry wins (commutative)
    const winner = JSON.stringify(bare) <= JSON.stringify(enriched) ? bare : enriched;
    expect((ab[key] as { entry: StockEntry }).entry).toEqual(winner);
  });

  it('equal versions, ACTIVE vs TOMBSTONED: the deletion always wins in both orders', () => {
    const left = { [key]: active({ id: key }, A) };
    const right = { [key]: tomb(key, 'ing1', A) };
    expect(mergeStockSections(left, right)).toEqual(right);
    expect(mergeStockSections(right, left)).toEqual(right);
  });

  it('equal versions, different tombstone stubs: deterministic tie-break on the serialized stub', () => {
    const left = { [key]: tomb(key, 'ing1', A) };
    const right = {
      [key]: {
        state: 'tombstoned' as const,
        stub: { id: key, ingredient_id: 'zzz' },
        version: A,
        removed: A,
      },
    };
    expect(mergeStockSections(left, right)).toEqual(mergeStockSections(right, left));
  });

  it('equal versions, one stub absent and one present: the smaller serialized stub wins', () => {
    const left = { [key]: tomb(key, 'ing1', A) };
    const right = { [key]: { state: 'tombstoned' as const, version: A, removed: A } };
    expect(mergeStockSections(left, right)).toEqual(mergeStockSections(right, left));
  });

  it('properties: commutative, associative and idempotent over N envelopes, tombstones included', () => {
    const envelopes: Array<[string, StockEnvelope]> = [
      ['st_a', active({ id: 'st_a', ingredient_id: 'a' }, ver(100, 'a'))],
      ['st_a', tomb('st_a', 'a', ver(150, 'b'))],
      ['st_a', active({ id: 'st_a', ingredient_id: 'a', quantity: 2, unit: 'g' }, ver(300, 'c'))],
      ['st_b', active({ id: 'st_b', ingredient_id: 'b' }, ver(120, 'a'))],
      ['st_b', tomb('st_b', 'b', ver(110, 'b'))],
      ['st_c', tomb('st_c', 'c', ver(90, 'a'))],
      ['st_c', tomb('st_c', 'c', ver(95, 'b'))],
    ];
    const sections = envelopes.map(([entryKey, env]) => ({ [entryKey]: env }) as StockSection);
    const mergeAll = (list: StockSection[]): StockSection => list.reduce((acc, s) => mergeStockSections(acc, s), {});
    // Commutativity: every permutation converges to the same state
    const permutations = [
      sections,
      [...sections].reverse(),
      [sections[2], sections[0], sections[4], sections[1], sections[6], sections[3], sections[5]],
    ];
    const references = permutations.map(mergeAll);
    expect(references[1]).toEqual(references[0]);
    expect(references[2]).toEqual(references[0]);
    // Associativity: any grouping gives the same result
    const grouped = mergeStockSections(mergeStockSections(sections[0], sections[1]), mergeAll(sections.slice(2)));
    expect(grouped).toEqual(references[0]);
    // Idempotence
    expect(mergeStockSections(references[0], references[0])).toEqual(references[0]);
  });
});

/* ------------------------------------------------------------------ */
/* § 4.2.3 — purge */
/* ------------------------------------------------------------------ */

describe('purgeStockTombstones', () => {
  it('drops only the expired tombstones, never an ACTIVE envelope', () => {
    const now = 1_000_000_000_000;
    const retention = 90 * 24 * 60 * 60 * 1000;
    const stock: StockSection = {
      old: tomb('old', 'a', ver(now - retention - 1)),
      fresh: tomb('fresh', 'b', ver(now - retention + 1)),
      kept: active({ id: 'kept', ingredient_id: 'c' }, ver(now - retention - 1)),
    };
    const purged = purgeStockTombstones(stock, retention, now);
    expect(Object.keys(purged).sort()).toEqual(['fresh', 'kept']);
    expect(purgeStockTombstones(stock, 0, now)).toEqual(stock); // 0 = never purge
    expect(purgeStockTombstones(stock, retention, now)).toEqual(purged); // idempotent
  });
});

/* ------------------------------------------------------------------ */
/* § 6.1 — derived presence */
/* ------------------------------------------------------------------ */

describe('stockEntryIsEnriched (kept optional properties are information)', () => {
  it('a bare presence entry is not enriched', () => {
    expect(stockEntryIsEnriched(entry())).toBe(false);
  });
  it('every kept optional property makes the entry enriched', () => {
    expect(stockEntryIsEnriched(entry({ quantity: 2, unit: 'kg' }))).toBe(true);
    expect(stockEntryIsEnriched(entry({ quantity: 2 }))).toBe(true);
    expect(stockEntryIsEnriched(entry({ permanent: true }))).toBe(true);
    expect(stockEntryIsEnriched(entry({ permanent: true, exhausted_at: '2026-11-20' }))).toBe(true);
    expect(stockEntryIsEnriched(entry({ note: 'x' }))).toBe(true);
  });
});

describe('stockWithinEntriesCap (global cap of the unified stock)', () => {
  it('stays under the cap', () => {
    const stock: StockSection = {
      k1: activeEnvelope(entry(), ver(1)),
      k2: activeEnvelope(entry({ id: 'st_ing2', ingredient_id: 'ing2' }), ver(2)),
    };
    expect(stockWithinEntriesCap(stock)).toBe(true);
  });
  it('refuses beyond the cap', () => {
    const stock: StockSection = {};
    for (let i = 0; i < STOCK_LIMITS.entries; i++) {
      stock[`k${i}`] = activeEnvelope(entry({ id: `st_ing${i}`, ingredient_id: `ing${i}` }), ver(i + 1));
    }
    expect(stockWithinEntriesCap(stock)).toBe(true);
    stock.extra = activeEnvelope(entry({ id: 'st_more', ingredient_id: 'more' }), ver(999));
    expect(stockWithinEntriesCap(stock)).toBe(false);
  });
  it('counts tombstones nowhere: they never block a write', () => {
    const stock: StockSection = {};
    for (let i = 0; i < STOCK_LIMITS.tombstones + 5; i++) {
      stock[`t${i}`] = tombstoneEnvelope({ id: `st_ing${i}`, ingredient_id: `ing${i}` }, ver(i + 1));
    }
    expect(stockWithinEntriesCap(stock)).toBe(true);
  });
});

describe('stockDerivedPresence (presence first, permanent exhausted excluded)', () => {
  it('lists the ACTIVE ingredient ids, deduplicated in the insertion order', () => {
    const stock: StockSection = {
      st_a1: active({ id: 'st_a1', ingredient_id: 'a' }, ver(100)),
      st_a2: active({ id: 'st_a2', ingredient_id: 'a', quantity: 1, unit: 'g' }, ver(101)),
      st_gone: tomb('st_gone', 'g', ver(102)),
      st_p: active({ id: 'st_p', ingredient_id: 'p' }, ver(103)),
    };
    expect(stockDerivedPresence(stock)).toEqual(['a', 'p']);
  });

  it('a permanently exhausted marker is not present; an active permanent is', () => {
    const stock: StockSection = {
      st_pe: active({ id: 'st_pe', ingredient_id: 'pe', permanent: true, exhausted_at: '2026-01-01' }, ver(100)),
      st_pa: active({ id: 'st_pa', ingredient_id: 'pa', permanent: true }, ver(101)),
    };
    expect(stockDerivedPresence(stock)).toEqual(['pa']);
  });
});

describe('stockRemovalTarget / tombstonedFromEntry / tombstoneAllEntries (E3, one entry per action)', () => {
  it('E3 targets the deterministic presence entry first, whatever its age', () => {
    const deterministic = presenceEntryId('a');
    const stock: StockSection = {
      [deterministic]: active({ id: deterministic, ingredient_id: 'a', added_at: '2026-01-01T10:00:00Z' }, ver(100)),
      st_a1: active(
        { id: 'st_a1', ingredient_id: 'a', quantity: 1, unit: 'g', added_at: '2026-01-02T10:00:00Z' },
        ver(101)
      ),
    };
    expect(stockRemovalTarget(stock, 'a')).toBe(deterministic);
  });

  it('without the deterministic key, E3 targets the newest added_at; ties go to the smallest id', () => {
    const stock: StockSection = {
      st_a9: active({ id: 'st_a9', ingredient_id: 'a', added_at: '2026-01-01T10:00:00Z' }, ver(100)),
      st_a3: active({ id: 'st_a3', ingredient_id: 'a', added_at: '2026-01-02T10:00:00Z' }, ver(101)),
      st_a7: active({ id: 'st_a7', ingredient_id: 'a', added_at: '2026-01-02T10:00:00Z' }, ver(102)),
    };
    expect(stockRemovalTarget(stock, 'a')).toBe('st_a3');
  });

  it('a tombstoned envelope is never a removal target', () => {
    const stock: StockSection = {
      st_a1: tomb('st_a1', 'a', ver(100)),
    };
    expect(stockRemovalTarget(stock, 'a')).toBeNull();
  });

  it('tombstonedFromEntry writes the stub from the real entry and keeps the given version', () => {
    const envelope = active(
      {
        id: 'st_a1',
        ingredient_id: 'a',
        quantity: 2,
        unit: 'g',
        note: 'opened',
        added_at: '2026-01-01T10:00:00Z',
      },
      ver(100)
    );
    const next = tombstonedFromEntry(envelope, ver(200));
    expect(next.state).toBe('tombstoned');
    if (next.state === 'tombstoned') {
      expect(next.stub).toEqual({ id: 'st_a1', ingredient_id: 'a' });
      expect(next.version).toEqual(ver(200));
      expect(next.removed).toEqual(ver(200));
    }
  });

  it('an already tombstoned envelope passes through unchanged (never re-tombstoned)', () => {
    const existing = tomb('st_a1', 'a', ver(100));
    expect(tombstonedFromEntry(existing, ver(200))).toBe(existing);
  });

  it('the global clear tombstones every ACTIVE entry, same version', () => {
    const stock: StockSection = {
      st_a1: active({ id: 'st_a1', ingredient_id: 'a' }, ver(100)),
      st_b1: active({ id: 'st_b1', ingredient_id: 'b', quantity: 1, unit: 'g', note: 'open' }, ver(101)),
      st_a2: tomb('st_a2', 'a2', ver(99)),
    };
    const next = tombstoneAllEntries(stock, ver(200));
    expect(next.st_a2).toBe(stock.st_a2); // the old tombstone stays untouched
    expect(next.st_a1?.state).toBe('tombstoned');
    expect(next.st_b1?.state).toBe('tombstoned');
    if (next.st_b1?.state === 'tombstoned') {
      expect(next.st_b1.stub).toEqual({ id: 'st_b1', ingredient_id: 'b' });
    }
    expect(stockDerivedPresence(next)).toEqual([]);
  });

  it('clearing an empty stock returns the same reference (pure idempotence)', () => {
    const stock: StockSection = { st_a1: tomb('st_a1', 'a', ver(100)) };
    expect(tombstoneAllEntries(stock, ver(200))).toBe(stock);
    expect(tombstoneAllEntries({}, ver(200))).toEqual({});
  });

  it('presenceEnvelope builds the bare deterministic ACTIVE envelope (added_at = the version date)', () => {
    const envelope = presenceEnvelope('tomate', ver(1_700_000_000_000, 'devA'));
    expect(envelope.state).toBe('active');
    expect(envelope.state === 'active' ? envelope.version : null).toEqual(ver(1_700_000_000_000, 'devA'));
    expect(envelope.state === 'active' ? envelope.entry.id : null).toBe('st_tomate');
    expect(envelope.state === 'active' ? envelope.entry.added_at : null).toBe(
      new Date(1_700_000_000_000).toISOString()
    );
    expect(envelope.state === 'active' ? 'quantity' in envelope.entry : true).toBe(false);
    expect(envelope.state === 'active' ? 'note' in envelope.entry : true).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* § 5 — deterministic ids: injectivity, round-trip, explicit refusals */
/* ------------------------------------------------------------------ */

describe('presenceEntryId / decodePresenceEntryId (injective over all Unicode)', () => {
  const SOURCES = [
    'YS8',
    'a/',
    'a_1',
    'a/1',
    'ing_123',
    '.hidden',
    '__reserved__',
    'guest:abc',
    'e\u0301', // e + combining acute
    'é', // U+00E9 (precomposed)
    '😀', // U+1F600
    '😁', // U+1F601 — SAME high surrogate as 😀 (the exact v3 flaw)
    'a😀b',
    '𝕏', // U+1D54F
    'ab/𝕏_',
    '...dots...',
    '',
  ];

  it('refuses an empty source explicitly (never a bare st_ id)', () => {
    expect(() => presenceEntryId('')).toThrow();
  });

  it('produces distinct ids for every distinct source (injectivity)', () => {
    const ids = SOURCES.filter((s) => s.length > 0).map((s) => presenceEntryId(s));
    expect(new Set(ids).size).toBe(ids.length);
    // The astral pair sharing its high surrogate is resolved by code points
    expect(presenceEntryId('😀')).not.toBe(presenceEntryId('😁'));
    // Combining vs precomposed are distinct code points → distinct ids
    expect(presenceEntryId('e\u0301')).not.toBe(presenceEntryId('é'));
    // Cross-family adversarial pairs (the chef's examples)
    expect(presenceEntryId('YS8')).toBe('st_YS8');
    expect(presenceEntryId('a/')).not.toBe(presenceEntryId('YS8'));
    expect(presenceEntryId('a_1')).not.toBe(presenceEntryId('a/1'));
    // The reserved pattern is escaped by branch choice: its raw form can never be reached
    // (the raw branch excludes reserved ids), which is exactly what keeps injectivity
    expect(presenceEntryId('__x__')).toBe('st___x__');
    expect(presenceEntryId('a/b').includes('/')).toBe(false);
  });

  it('round-trips every source id exactly (decode ∘ encode = identity)', () => {
    for (const source of SOURCES) {
      if (source.length === 0) continue;
      const id = presenceEntryId(source);
      expect(decodePresenceEntryId(id)).toBe(source);
      expect(isDecodablePresenceEntryId(id)).toBe(true);
    }
  });

  it('is deterministic: the same source always gives the same id', () => {
    expect(presenceEntryId('ing_9')).toBe(presenceEntryId('ing_9'));
  });

  it('never produces an id over the executed bound (worst case ≈ 1 340 bytes under 1 500)', () => {
    const worst = 'é'.repeat(190); // every character escapes: 190 × 7 + prefix
    const id = presenceEntryId(worst);
    expect(utf8Length(id)).toBeLessThanOrEqual(1500);
    expect(decodePresenceEntryId(id)).toBe(worst);
    // A source that WOULD exceed the bound is refused by validation before any write
    const beyond = 'é'.repeat(300);
    expect(entryIdWithinBounds(presenceEntryId(beyond))).toBe(false);
  });

  it('the decoder refuses a wrong prefix; malformed tokens fail isDecodable, not the decoder', () => {
    expect(() => decodePresenceEntryId('ing1')).toThrow();
    // The decoder is not a validator (ids reaching it were produced by presenceEntryId):
    // the malformed-token check lives in isDecodablePresenceEntryId
    expect(isDecodablePresenceEntryId('st_x.0g')).toBe(false);
    expect(isDecodablePresenceEntryId('st_ing1')).toBe(true);
  });

  it('the module source holds no Buffer and no process (browser/server parity)', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, 'entries.ts'), 'utf8');
    expect(source.includes('Buffer')).toBe(false);
    expect(/\bprocess\b/.test(source)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Calendar dates (E2) */
/* ------------------------------------------------------------------ */

describe('isCalendarDate (E2: YYYY-MM-DD, no time, no timezone)', () => {
  it('accepts a plain calendar date and refuses instants', () => {
    expect(isCalendarDate('2026-01-15')).toBe(true);
    expect(ISO_CALENDAR_DATE.test('2026-01-15T10:00:00Z')).toBe(false);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-1-5')).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Identity invariant across every mechanism (post-validation guarantee) */
/* ------------------------------------------------------------------ */

describe('the identity invariant id == key holds through every mechanism', () => {
  it('merge outputs always satisfy it', () => {
    let stock: StockSection = {};
    stock = mergeStockSections(stock, {
      [presenceEntryId('a')]: active({ id: presenceEntryId('a'), ingredient_id: 'a' }, ver(100)),
      [presenceEntryId('b')]: tomb(presenceEntryId('b'), 'b', ver(110)),
    });
    stock = mergeStockSections(stock, {
      [presenceEntryId('z')]: active({ id: presenceEntryId('z'), ingredient_id: 'z' }, ver(200)),
    });
    for (const [key, envelope] of Object.entries(stock)) {
      const identity = envelope.state === 'active' ? envelope.entry.id : envelope.stub?.id;
      expect(identity).toBe(key);
    }
  });
});

describe('parseStockSectionUnbounded (own-state read, lot F1 A4 — chef decision AR-1, option α)', () => {
  it('reads a stock over the caps WHOLE: 2 601 envelopes intact, no key dropped (X-17 scenario)', () => {
    const stock: StockSection = {};
    // 601 active entries (the global cap is 600: one extra toggle made offline) ...
    for (let i = 0; i < 601; i++) {
      stock[`st_i${i}`] = active({ id: `st_i${i}`, ingredient_id: `i${i}` }, ver(100 + i));
    }
    // ... plus 2 000 tombstones (the adopted deletions)
    for (let i = 0; i < 2000; i++) {
      stock[`st_t${i}`] = tomb(`st_t${i}`, `t${i}`, ver(1000 + i));
    }
    const counts = stockSectionCounts(stock);
    expect(counts.active).toBe(601);
    expect(counts.tombstones).toBe(2000);
    // The bounded admission reader refuses the whole section (unchanged behavior)...
    expect(parseStockSection(stock)).toBeNull();
    // ... while the own-state reader returns EVERY envelope: the section the device holds
    // is re-read intact — nothing silently truncated.
    const own = parseStockSectionUnbounded(stock);
    expect(own && Object.keys(own).length).toBe(2601);
    expect(own?.['st_i600']).toBeDefined();
  });

  it('keeps the per-envelope tolerance: one malformed envelope is still dropped', () => {
    const parsed = parseStockSectionUnbounded({
      st_ing1: active({ id: 'st_ing1' }, ver(100)),
      broken: { state: 'active', version: ver(5) }, // no entry: corruption, dropped
    });
    expect(parsed && Object.keys(parsed)).toEqual(['st_ing1']);
  });

  it('refuses a section that is not a plain object (shape rule unchanged)', () => {
    expect(parseStockSectionUnbounded(null)).toBeNull();
    expect(parseStockSectionUnbounded([active({ id: 'x' }, ver(1))])).toBeNull();
  });
});

describe('stripRetiredExpiryProperties — migration M3 (lot F2-L2-a3, complete DLC/DDM removal)', () => {
  const legacyEntry = {
    id: 'st_ing1',
    ingredient_id: 'ing1',
    origin: 'manual',
    added_at: '2026-11-01T10:00:00Z',
    quantity: 2,
    unit: 'kg',
    expires_at: '2026-02-01',
    expiry_type: 'DDM',
  };

  it('removes EXACTLY the retired properties, everything else travels verbatim', () => {
    const stock = { st_ing1: { state: 'active', entry: legacyEntry, version: ver(100) } };
    const cleaned = stripRetiredExpiryProperties(stock) as typeof stock;
    const entryShape = (cleaned.st_ing1 as { entry: Record<string, unknown> }).entry;
    expect('expires_at' in entryShape).toBe(false);
    expect('expiry_type' in entryShape).toBe(false);
    // Every other field preserved, byte for byte
    expect(entryShape).toEqual({
      id: 'st_ing1',
      ingredient_id: 'ing1',
      origin: 'manual',
      added_at: '2026-11-01T10:00:00Z',
      quantity: 2,
      unit: 'kg',
    });
    expect((cleaned.st_ing1 as { version: unknown }).version).toEqual(ver(100));
  });

  it('preserves the F1 semantics of permanent and exhausted_at, untouched (C6)', () => {
    const stock = {
      st_sel: {
        state: 'active',
        entry: {
          id: 'st_sel',
          ingredient_id: 'sel',
          origin: 'manual',
          added_at: '2026-11-01T10:00:00Z',
          permanent: true,
          exhausted_at: '2026-01-15',
        },
        version: ver(200),
      },
    };
    const cleaned = stripRetiredExpiryProperties(stock) as typeof stock;
    const entryShape = (cleaned.st_sel as { entry: Record<string, unknown> }).entry;
    expect(entryShape.permanent).toBe(true);
    expect(entryShape.exhausted_at).toBe('2026-01-15');
  });

  it('never touches a tombstone (no business data to strip)', () => {
    const stock = {
      st_t1: {
        state: 'tombstoned',
        stub: { id: 'st_t1', ingredient_id: 't1' },
        version: ver(300),
        removed: ver(300),
      },
    };
    expect(stripRetiredExpiryProperties(stock)).toBe(stock);
  });

  it('is re-runnable without damage: no-op when nothing is retired (same reference)', () => {
    const stock = {
      st_ing1: active({ id: 'st_ing1', ingredient_id: 'ing1' }, ver(100)),
    };
    expect(stripRetiredExpiryProperties(stock)).toBe(stock);
    const once = stripRetiredExpiryProperties({
      st_ing1: { state: 'active', entry: legacyEntry, version: ver(100) },
    });
    expect(stripRetiredExpiryProperties(once)).toBe(once);
  });

  it('leaves non-object sections untouched and cleans the parsed result of a legacy document', () => {
    expect(stripRetiredExpiryProperties(null)).toBeNull();
    expect(stripRetiredExpiryProperties('stock')).toBe('stock');
    // Server path (merge base): strip, then parse — a legacy document converges
    const legacyDoc = { st_ing1: { state: 'active', entry: legacyEntry, version: ver(100) } };
    const parsed = parseStockSection(stripRetiredExpiryProperties(legacyDoc))!;
    expect(parsed.st_ing1?.state).toBe('active');
    const cleanedEntry = (parsed.st_ing1 as unknown as { entry: Record<string, unknown> }).entry;
    expect('expires_at' in cleanedEntry).toBe(false);
    expect('expiry_type' in cleanedEntry).toBe(false);
    expect(cleanedEntry.quantity).toBe(2);
    expect(cleanedEntry.unit).toBe('kg');
  });
});

describe('compareVersions stays the shared HLC authority (imported by the merge)', () => {
  it('orders two versions physically, then by counter, then by device', () => {
    expect(compareVersions(ver(100), ver(200))).toBeLessThan(0);
    expect(
      compareVersions({ physical: 100, counter: 1, device: 'd' }, { physical: 100, counter: 2, device: 'd' })
    ).toBeLessThan(0);
    expect(
      compareVersions({ physical: 100, counter: 1, device: 'a' }, { physical: 100, counter: 1, device: 'b' })
    ).toBeLessThan(0);
    expect(compareVersions(ver(100, 'd'), ver(100, 'd'))).toBe(0);
  });
});
