import { describe, expect, it } from 'vitest';
import { applyRegionIdPlan, planForCountry, planRegionIds, remapAddressRegion } from './regionIds';
import { parseStoredCountries } from './countries';
import type { CountryRecord } from './types';

const country = (id: string, regions: [string, string][]): CountryRecord => ({
  id,
  dial: '+000',
  enabled: true,
  regions: regions.map(([rid, name]) => ({ id: rid, name_fr: name, name_ar: name })),
});

describe('global uniqueness of region ids (chef Option 2)', () => {
  it('the list parser drops the countries holding an ambiguous region id (both sides)', () => {
    const raw = [
      { id: 'BR', dial: '+55', enabled: true, regions: [{ id: 'ce', name_fr: 'Ceará', name_ar: 'Ceará' }] },
      { id: 'CM', dial: '+237', enabled: true, regions: [{ id: 'ce', name_fr: 'Centre', name_ar: 'Centre' }] },
      { id: 'TN', dial: '+216', enabled: true, regions: [{ id: 'tunis', name_fr: 'Tunis', name_ar: 'تونس' }] },
    ];
    const parsed = parseStoredCountries(raw);
    expect(parsed.map((c) => c.id)).toEqual(['TN']); // BR and CM hold the ambiguous 'ce'
  });

  it('plans a qualified id for EVERY country holding a colliding id (symmetric rule)', () => {
    const countries = [
      country('BR', [
        ['ce', 'Ceará'],
        ['pe', 'Pernambuco'],
      ]),
      country('CM', [
        ['ce', 'Centre'],
        ['ou', 'Ouest'],
      ]),
      country('TN', [
        ['tunis', 'Tunis'],
        ['sfax', 'Sfax'],
      ]),
    ];
    const plan = planRegionIds(countries);
    expect(plan.entries).toEqual([
      { country: 'BR', old_id: 'ce', new_id: 'br_ce' },
      { country: 'CM', old_id: 'ce', new_id: 'cm_ce' },
    ]);
    expect(plan.unresolvable).toEqual([]);
    // Unique ids are untouched:
    expect(planForCountry(plan, 'TN').size).toBe(0);
  });

  it('is deterministic and order-independent (same plan whatever the input order)', () => {
    const a = planRegionIds([country('BR', [['ce', 'Ceará']]), country('CM', [['ce', 'Centre']])]);
    const b = planRegionIds([country('CM', [['ce', 'Centre']]), country('BR', [['ce', 'Ceará']])]);
    expect(a.entries).toEqual(b.entries);
  });

  it('never resolves an ambiguity arbitrarily: an unresolvable qualified id is reported', () => {
    // 'pe' collides between BR and PE (the country id itself!); the qualified 'br_pe' is
    // ALSO a region of another country: BR's line is reported unresolvable, PE's is fine
    // ('pe_pe' is free) — nothing invented, BR is left untouched for the chef to decide.
    const countries = [
      country('BR', [['pe', 'Pernambuco']]),
      country('PE', [['pe', 'Lima']]),
      country('XX', [['br_pe', 'Some region']]),
    ];
    const plan = planRegionIds(countries);
    expect(plan.unresolvable).toEqual([{ country: 'BR', old_id: 'pe', new_id: 'br_pe', reason: 'collision' }]);
    expect(plan.entries).toEqual([{ country: 'PE', old_id: 'pe', new_id: 'pe_pe' }]);
  });

  it('applies the plan without touching the names (only the identity moves)', () => {
    const br = country('BR', [
      ['ce', 'Ceará'],
      ['pe', 'Pernambuco'],
    ]);
    const plan = planRegionIds([br, country('CM', [['ce', 'Centre']])]);
    const next = applyRegionIdPlan(br, plan);
    expect(next.regions).toEqual([
      { id: 'br_ce', name_fr: 'Ceará', name_ar: 'Ceará' },
      { id: 'pe', name_fr: 'Pernambuco', name_ar: 'Pernambuco' },
    ]);
  });

  it('remaps a stored address region reference through the plan only when needed', () => {
    const plan = planRegionIds([country('BR', [['ce', 'Ceará']]), country('CM', [['ce', 'Centre']])]);
    expect(remapAddressRegion('BR', 'ce', plan)).toBe('br_ce');
    expect(remapAddressRegion('BR', 'pe', plan)).toBeNull(); // unique id: untouched
    expect(remapAddressRegion('TN', 'tunis', plan)).toBeNull();
  });
});
