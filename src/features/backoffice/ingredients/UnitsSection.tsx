import { useId, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  validateTargetUnitInput,
  type TargetDimension,
  type TargetUnit,
  type TargetUnitEditorError,
  type TargetUnitEditorInput,
} from '@/core/units';
import { useContainer, useCatalog, useStore } from '@/app/ContainerContext';
import { useLanguage } from '@/app/providers/LanguageContext';
import { useCloseOnBack } from '@/shared/hooks/useCloseOnBack';
import { useGuardedClose } from '@/shared/hooks/useGuardedClose';
import { ModalShell } from '@/shared/ui/ModalShell';
import { format, type BackofficeTexts } from '../i18n/backofficeTexts';
import { useBackofficeText } from '../i18n/useBackofficeText';
import { useNotify } from '../shell/NotifyContext';

const INPUT = 'w-full px-3 py-2 text-xs rounded-lg bg-card border border-slate-200 dark:border-slate-700 mt-1';
const LABEL = 'text-[11px] font-bold text-slate-600 dark:text-slate-300';

/** The editor draft of the TARGET form: code, symbol, dimension, factor and the French
 *  display name (written to the global i18n engine at save — never a legacy field). */
interface UnitDraft {
  id?: string;
  code: string;
  symbol: string;
  dimensionCode: 'MASS' | 'VOLUME' | null;
  baseFactor: string;
  nameFr: string;
}

const draftOf = (): UnitDraft => ({
  code: '',
  symbol: '',
  dimensionCode: null,
  baseFactor: '',
  nameFr: '',
});

/** The dimension CODE of a target unit document (the docs carry the dimension_id). */
const dimensionCodeOf = (unit: TargetUnit, dimensions: readonly TargetDimension[]): 'MASS' | 'VOLUME' | null =>
  dimensions.find((d) => d.id === unit?.dimension_id)?.code ?? null;

const draftToInput = (draft: UnitDraft): TargetUnitEditorInput => ({
  code: draft.code,
  symbol: draft.symbol.trim() === '' ? null : draft.symbol,
  dimensionCode: draft.dimensionCode,
  base_factor: draft.baseFactor.trim() === '' ? null : Number(draft.baseFactor),
  nameFr: draft.nameFr,
});

/** Error of a submission refused by the target rules, told by the field it is about. */
function unitErrorMessage(errors: TargetUnitEditorError[], b: BackofficeTexts): string {
  const first = errors[0];
  if (!first) return '';
  if (first.field === 'code') return b.unitErrCode;
  if (first.field === 'name') return b.unitErrName;
  if (first.field === 'symbol') return b.unitErrSymbol;
  if (first.field === 'dimension') return b.unitErrDimension;
  return first.reason === 'without-dimension' ? b.unitErrFactorNoDim : b.unitErrFactor;
}

interface UnitEditorModalProps {
  draft: UnitDraft;
  /** Every unit of the registry (duplicate codes refused, the edited one keeps its own). */
  units: readonly TargetUnit[];
  dimensions: readonly TargetDimension[];
  onSave: (input: TargetUnitEditorInput, id?: string) => void;
  onClose: () => void;
}

/** Create or edit one unit of the central registry (target form): the code is the durable
 *  identity, the symbol stays optional and TRUE, a factor is never invented, and the
 *  French name goes to the global i18n engine (one `unit_translations` row at save). */
function UnitEditorModal({ draft: initial, units, dimensions, onSave, onClose }: UnitEditorModalProps) {
  const b = useBackofficeText();
  const isNew = !initial.id;
  const [draft, setDraft] = useState<UnitDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const codeId = useId();
  useCloseOnBack(true, onClose);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const dismiss = useGuardedClose(dirty, onClose, b.unitDiscard);
  const set = (patch: Partial<UnitDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const title = isNew ? b.unitAdd : format(b.unitEditNamed, { name: draft.nameFr || draft.code });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = draftToInput(draft);
    const errors = validateTargetUnitInput(input, units, dimensions, draft.id);
    if (errors.length) setError(unitErrorMessage(errors, b));
    else onSave(input, draft.id);
  };

  return (
    <ModalShell onDismiss={dismiss}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-lg bg-surface rounded-2xl border border-line p-5 sm:p-6 shadow-2xl text-ink"
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
          <h3 className="font-extrabold text-base text-ink truncate">{title}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1 shrink-0" aria-label={b.close}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={submit} className="pt-4 space-y-4">
          {error && (
            <p
              role="alert"
              className="p-2.5 rounded-lg bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 text-xs font-semibold"
            >
              {error}
            </p>
          )}
          <label className={LABEL}>
            {b.unitCode}
            <input
              type="text"
              value={draft.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              placeholder="KILOGRAM"
              className={INPUT}
              list={codeId}
              required
            />
            <datalist id={codeId}>
              {units.map((u) => (
                <option key={u.id} value={u.code} />
              ))}
            </datalist>
            <p className="text-[11px] text-ink-muted mt-1.5">{b.unitCodeHint}</p>
          </label>
          <label className={LABEL}>
            {b.unitName}
            <input
              type="text"
              value={draft.nameFr}
              onChange={(e) => set({ nameFr: e.target.value })}
              placeholder="Kilogramme"
              className={INPUT}
              required
            />
          </label>
          <label className={LABEL}>
            {b.unitSymbol}
            <input
              type="text"
              value={draft.symbol}
              onChange={(e) => set({ symbol: e.target.value })}
              placeholder="kg"
              className={INPUT}
            />
          </label>
          <fieldset>
            <legend className={LABEL}>{b.unitDimension}</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {([null, 'MASS', 'VOLUME'] as const).map((code) => (
                <label
                  key={code ?? 'none'}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer transition ${
                    draft.dimensionCode === code
                      ? 'border-brand bg-brand/10 text-brand-text'
                      : 'border-line text-ink-muted hover:text-ink'
                  }`}
                >
                  <input
                    type="radio"
                    name="unit-dimension"
                    className="accent-brand"
                    checked={draft.dimensionCode === code}
                    onChange={() => set({ dimensionCode: code, baseFactor: code ? draft.baseFactor : '' })}
                  />
                  {code === null ? b.unitDimNone : code === 'MASS' ? b.unitKindMass : b.unitKindVolume}
                </label>
              ))}
            </div>
          </fieldset>
          {draft.dimensionCode && (
            <label className={LABEL}>
              {b.unitFactor}
              <input
                type="number"
                min="0"
                step="any"
                value={draft.baseFactor}
                onChange={(e) => set({ baseFactor: e.target.value })}
                className={INPUT}
              />
              <p className="text-[11px] text-ink-muted mt-1.5">{b.unitFactorHint}</p>
            </label>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900"
            >
              {b.cancel}
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-brand text-on-brand text-xs font-bold hover:bg-brand-strong shadow-sm transition"
            >
              {b.save}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
}

/**
 * The units of the central registry, managed by the super admin in the TARGET form:
 * the visitors see the localized names everywhere a unit is shown.
 */
export function UnitsSection() {
  const { catalogAdmin, unitRegistry } = useContainer();
  useStore(unitRegistry);
  const { units: targets } = useCatalog();
  const dimensions = unitRegistry.getState().dimensions;
  const b = useBackofficeText();
  const { language } = useLanguage();
  const notify = useNotify();
  const [editing, setEditing] = useState<UnitDraft | null>(null);
  const report = (ok: boolean) => {
    if (!ok) notify(b.unitSavedLocal, true);
    else notify(b.unitSaved);
    setEditing(null);
  };

  const save = async (input: TargetUnitEditorInput, id?: string) => {
    const candidate = catalogAdmin.buildTargetUnit(input, dimensions, id);
    const result = await catalogAdmin.saveUnit(candidate);
    if (result.ok) await catalogAdmin.saveUnitName(candidate.id, input.nameFr);
    report(result.ok);
  };

  const remove = async (unit: TargetUnit) => {
    const name = unitRegistry.unitName(unit.id, language);
    if (!window.confirm(format(b.unitDeleteConfirm, { name }))) return;
    const result = await catalogAdmin.deleteUnit(unit.id);
    if (result.ok) notify(b.unitDeleted);
    else notify(b.unitSavedLocal, true);
  };

  return (
    <section className="rounded-2xl bg-card border border-line shadow-xs p-4 space-y-3" aria-label={b.unitTitle}>
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-extrabold text-ink">{b.unitTitle}</h2>
          <p className="text-[11px] text-ink-muted">{b.unitHint}</p>
        </div>
        <button
          type="button"
          onClick={() => setEditing(draftOf())}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-on-brand text-xs font-bold hover:bg-brand-strong transition shadow-sm"
        >
          <Plus className="w-4 h-4" />
          {b.unitAdd}
        </button>
      </div>

      {targets.length === 0 ? (
        <p className="text-xs text-ink-muted">{b.unitEmpty}</p>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-700/80 rounded-xl bg-surface border border-line overflow-hidden">
          {targets.map((unit) => {
            const name = unitRegistry.unitName(unit.id, language);
            return (
              <div key={unit.id} className="p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-ink truncate">{name}</p>
                  <p className="text-[11px] text-ink-muted truncate">
                    {unit.code}
                    {unit.symbol ? ` · ${unit.symbol}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setEditing({
                        id: unit.id,
                        code: unit.code,
                        symbol: unit.symbol ?? '',
                        dimensionCode: dimensionCodeOf(unit, dimensions),
                        baseFactor: unit.base_factor != null ? String(unit.base_factor) : '',
                        nameFr: unitRegistry.unitName(unit.id, 'fr'),
                      })
                    }
                    aria-label={format(b.unitEditNamed, { name })}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-brand-text hover:bg-brand/10"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(unit)}
                    aria-label={format(b.unitDelete, { name })}
                    title={b.unitDelete}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-rose-600 hover:bg-rose-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <UnitEditorModal
          draft={editing}
          units={targets}
          dimensions={dimensions}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
