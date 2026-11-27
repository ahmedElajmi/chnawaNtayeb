/**
 * Validation of the unit-editor input against the TARGET model (lot A — editor switch):
 * what the backoffice form may submit. Pure core, TypeScript only. A malformed input is
 * REFUSED with an explicit field+reason, never repaired, never requalified — no default
 * text, no invented factor, no invented dimension (chef framework: cuillères stay
 * factorless until the super admin establishes one).
 */

import { TARGET_CODE_PATTERN, type TargetDimension, type TargetUnit } from './targetModel';

/** Every editor error: the field and the explicit reason (translated by the interface). */
export type TargetUnitEditorError =
  | { field: 'code'; reason: 'required' | 'invalid' | 'duplicate' }
  | { field: 'symbol'; reason: 'spaces' }
  | { field: 'dimension'; reason: 'unknown' }
  | { field: 'base_factor'; reason: 'invalid' | 'without-dimension' }
  | { field: 'name'; reason: 'required' };

export interface TargetUnitEditorInput {
  /** Functional code (uppercase English, digits, underscores) — the durable identity. */
  code: string;
  /** True symbol only (kg, g, L, ml…) — null/'' when the unit has none. */
  symbol?: string | null;
  /** One of the registry dimensions' CODES (MASS | VOLUME) or null (counted unit). */
  dimensionCode?: 'MASS' | 'VOLUME' | null;
  /** Exact factor to the dimension base; null when not established. */
  base_factor?: number | null;
  /** The French display name of the new unit (an i18n row written at save). */
  nameFr: string;
}

/** The dimension documents of the live registry (codes must match one of them). */
export type DimensionCodes = readonly TargetDimension[];

/** Validates one editor submission; [] = acceptable. `editingId` excludes the edited unit
 *  from the duplicate-code check (a rename keeps its own code). */
export function validateTargetUnitInput(
  input: TargetUnitEditorInput,
  units: readonly TargetUnit[],
  dimensions: DimensionCodes,
  editingId?: string
): TargetUnitEditorError[] {
  const errors: TargetUnitEditorError[] = [];
  const code = input.code.trim();
  if (code === '') errors.push({ field: 'code', reason: 'required' });
  else if (!TARGET_CODE_PATTERN.test(code)) errors.push({ field: 'code', reason: 'invalid' });
  else if (units.some((u) => u.code === code && u.id !== editingId))
    errors.push({ field: 'code', reason: 'duplicate' });
  if (typeof input.symbol === 'string' && input.symbol.trim() !== input.symbol)
    errors.push({ field: 'symbol', reason: 'spaces' });
  if (input.dimensionCode) {
    const dim = dimensions.find((d) => d.code === input.dimensionCode);
    if (!dim) errors.push({ field: 'dimension', reason: 'unknown' });
  } else if (typeof input.base_factor === 'number') errors.push({ field: 'base_factor', reason: 'without-dimension' });
  if (typeof input.base_factor === 'number' && (!Number.isFinite(input.base_factor) || input.base_factor <= 0))
    errors.push({ field: 'base_factor', reason: 'invalid' });
  if (input.nameFr.trim() === '') errors.push({ field: 'name', reason: 'required' });
  return errors;
}

/** Builds the target document of an accepted submission (id kept when editing, generated
 *  by the caller when creating — the core never invents ids). */
export function targetUnitFromInput(input: TargetUnitEditorInput, dimensions: DimensionCodes): Omit<TargetUnit, 'id'> {
  const symbol = typeof input.symbol === 'string' && input.symbol.trim() !== '' ? input.symbol.trim() : undefined;
  const dim = input.dimensionCode ? dimensions.find((d) => d.code === input.dimensionCode) : undefined;
  return {
    code: input.code.trim(),
    ...(symbol ? { symbol } : {}),
    ...(dim ? { dimension_id: dim.id } : {}),
    ...(typeof input.base_factor === 'number' && input.base_factor > 0 ? { base_factor: input.base_factor } : {}),
    is_active: true,
  };
}
