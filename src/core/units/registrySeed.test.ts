/**
 * Registry seed tests (lot F2-L2-a, M1 derivation — chef arbitrage: materialize the
 * existing code, never invent). Proves the derivation is deterministic, integrity-clean
 * by construction (`validateUnitRegistry` = zero problems), resolves EVERY purchase-unit
 * label of the built-in catalog (except the ambiguous « c.à.s / L », never a unit), and
 * keeps the validated classification: spoons = volume without an established factor,
 * counted units dimensionless, composed purchase units with their exact factors.
 */

import { describe, expect, it } from 'vitest';
import { initialIngredients } from '../catalog/seed/initialIngredients';
import { validateUnitRegistry } from './registry';
import { createMemoryRegistry, unitRelationFactor } from './registry';
import { deriveUnitRegistrySeed } from './registrySeed';

const seed = deriveUnitRegistrySeed();
const units = seed.units.map((entry) => entry.record);
const registry = createMemoryRegistry(units, seed.aliases);

describe('deriveUnitRegistrySeed — derivation and integrity', () => {
  it('is integrity-clean by construction (validateUnitRegistry = zero problems)', () => {
    expect(validateUnitRegistry(units, seed.aliases)).toEqual([]);
  });

  it('is deterministic: the same derivation always gives the same seed', () => {
    const again = deriveUnitRegistrySeed();
    expect(again).toEqual(seed);
  });

  it('seeds exactly two dimensions (mass, volume) with one base each (factor 1)', () => {
    expect(seed.dimensions).toEqual([{ id: 'mass' }, { id: 'volume' }]);
    expect(registry.standardFactor('g', 'g')).toEqual({ factor: 1 });
    expect(registry.standardFactor('ml', 'ml')).toEqual({ factor: 1 });
  });

  it('materializes the factor tables: g/kg and ml/cl/dl/L as units, gr/litre/litres as aliases', () => {
    expect(registry.byId('kg')?.factorToBase).toBe(1000);
    expect(registry.byId('dl')?.factorToBase).toBe(100);
    expect(registry.byToken('gr')?.id).toBe('g');
    expect(registry.byToken('litre')?.id).toBe('l');
    expect(registry.byToken('litres')?.id).toBe('l');
    // The canonical ids are the shortest keys: gr is an alias, never a unit
    expect(registry.byId('gr')).toBeNull();
    // The consumer entry point (unitRelationFactor, CT-A3) resolves the three written
    // forms through the SAME strict path: seed tokens derived at runtime, nothing persisted.
    expect(unitRelationFactor('gr', 'g', registry)).toBe(1);
    expect(unitRelationFactor('litre', 'ml', registry)).toBe(1000);
    expect(unitRelationFactor('litres', 'l', registry)).toBe(1);
    expect(unitRelationFactor('litre', 'kg', registry)).toBeNull(); // dimensions differ
  });

  it('seeds the spoons as volume units WITH their standard factors (D3 arbitrage 28/11)', () => {
    expect(registry.byId('c-a-s')?.dimension).toBe('volume');
    expect(registry.byId('c-a-s')?.factorToBase).toBe(15);
    expect(registry.byId('c-a-c')?.dimension).toBe('volume');
    expect(registry.byId('c-a-c')?.factorToBase).toBe(5);
    expect(registry.standardFactor('c-a-s', 'ml')).toEqual({ factor: 15 });
    expect(registry.standardFactor('c-a-c', 'l')).toEqual({ factor: 0.005 });
    // And the MASS conversion is never derived from the volume nature (no universal
    // mass conversion of the spoons — the per-ingredient values are ingredient_units rows)
    expect(registry.standardFactor('c-a-s', 'g')).toBeNull();
  });

  it('seeds the D5 written forms: « jaune » counted without factor, « gousse » alias of « gousses »', () => {
    expect(registry.byId('jaune')?.dimension).toBeUndefined();
    expect(registry.byId('jaune')?.factorToBase).toBeUndefined();
    expect(registry.byToken('gousse')?.id).toBe(registry.byToken('gousses')?.id);
    expect(registry.byToken('jaunes')?.id).toBe('jaune'); // plural written variant, same counted unit
    expect(registry.byToken('pièces')?.id).toBe('piece'); // plural written variant (D5 N1 form « pièces (durs) »)
  });

  it('seeds the counted/commercial units without dimension and without factor', () => {
    for (const id of ['piece', 'botte', 'boite', 'paquet', 'verre', 'pincee', 'gousses']) {
      expect(registry.byId(id)?.dimension).toBeUndefined();
      expect(registry.byId(id)?.factorToBase).toBeUndefined();
    }
  });

  it('materializes the composed purchase units with their exact factors', () => {
    expect(registry.byId('500-g')?.factorToBase).toBe(500);
    expect(registry.byId('100-g')?.factorToBase).toBe(100);
    expect(registry.byId('250-g')?.factorToBase).toBe(250);
    expect(registry.byId('boite-400-ml')?.dimension).toBe('volume');
    expect(registry.byId('boite-400-ml')?.factorToBase).toBe(400);
    expect(registry.byId('brique-20-cl')?.factorToBase).toBe(200);
    // Cross conversions work through the derived seed alone
    expect(registry.standardFactor('500-g', 'kg')).toEqual({ factor: 0.5 });
    expect(registry.standardFactor('boite-400-ml', 'l')).toEqual({ factor: 0.4 });
  });

  it('never seeds the ambiguous « c.à.s / L » label as a unit', () => {
    expect(registry.byToken('c.à.s / L')).toBeNull();
    expect(units.some((unit) => unit.id.includes('c-a-s-l'))).toBe(false);
  });

  it('resolves every purchase-unit label of the built-in catalog through the seed registry', () => {
    const unresolved: string[] = [];
    const seen = new Set<string>();
    for (const ingredient of initialIngredients) {
      const label =
        (ingredient as { default_purchase_unit_legacy_label?: string }).default_purchase_unit_legacy_label ??
        (ingredient as { default_purchase_unit_id?: string | null }).default_purchase_unit_id ??
        '';
      if (!label || seen.has(label)) continue;
      seen.add(label);
      if (!registry.byToken(label)) unresolved.push(label);
    }
    expect(unresolved).toEqual(['c.à.s / L']); // the only presence-only label (chef arbitrage)
  });

  it('gives every unit an alias covering its label (the written form resolves)', () => {
    for (const entry of seed.units) {
      expect(registry.byToken(entry.label)?.id).toBe(entry.record.id);
    }
  });

  it('keeps the identity rule on the whole seed, dimensioned or not', () => {
    for (const unit of units) {
      expect(registry.standardFactor(unit.id, unit.id)).toEqual({ factor: 1 });
    }
  });
});
