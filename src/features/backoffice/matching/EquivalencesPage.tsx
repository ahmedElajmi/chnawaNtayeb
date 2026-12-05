import { useMemo, useState } from 'react';
import { Plus, Power, Trash2, X } from 'lucide-react';
import type { IngredientUnitDoc } from '@/core/units';
import type { Ingredient } from '@/core/catalog';
import { useBackofficeText } from '../i18n/useBackofficeText';
import { format } from '../i18n/backofficeTexts';
import { useNotify } from '../shell/NotifyContext';
import { useCatalog, useContainer, useStore, useUnitOptions, useUnitRegistryLookup } from '@/app/ContainerContext';
import { useLanguage } from '@/app/providers/LanguageContext';
import { IngredientSearch } from '../ui/IngredientSearch';

const INPUT = 'w-full px-3 py-2 text-xs rounded-lg bg-card border border-slate-200 dark:border-slate-700 mt-1';
const LABEL = 'text-[11px] font-bold text-slate-600 dark:text-slate-300';
const BTN = 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold';
const BTN_MAIN = `${BTN} bg-brand text-on-brand`;
const BTN_GHOST = `${BTN} bg-secondary text-secondary-foreground`;

const number = (value: string) => (value.trim() === '' ? NaN : Number(value.replace(',', '.')));

/** Draft of one equivalence row while it is being added or edited. */
interface RowDraft {
  unitLabel: string;
  value: string;
  accuracy: 'exact' | 'estimated';
  note: string;
  active: boolean;
}

const emptyDraft = (accuracy: 'exact' | 'estimated' = 'estimated'): RowDraft => ({
  unitLabel: '',
  value: '',
  accuracy,
  note: '',
  active: true,
});

/**
 * D2/D3 administration (chef GO 28/11): the per-ingredient conversion equivalences
 * (`ingredient_units`) and the reference unit of an ingredient — all editable here,
 * persisted to the database on each save, and immediately taken into account by the
 * conversion engine (the store feeds it live; no redeployment). One equivalence per
 * (ingredient, unit) couple, by construction; no implicit value, no universal mass
 * conversion — every value is an explicit chef configuration.
 */
export function EquivalencesPage() {
  const b = useBackofficeText();
  const notify = useNotify();
  const container = useContainer();
  const { catalogAdmin } = container;
  const { ingredients } = useCatalog();
  useStore(container.unitRegistry); // live rows: the page follows the database
  const { getIngredientName, language } = useLanguage();
  const unitName = (unitId: string) => container.unitRegistry.unitName(unitId, language);
  const unitOptions = useUnitOptions();
  const lookup = useUnitRegistryLookup();

  const [ingredient, setIngredient] = useState<Ingredient | null>(null);
  const [referenceDraft, setReferenceDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<RowDraft>(emptyDraft());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<RowDraft>(emptyDraft());

  const liveUnits = container.unitRegistry.getState().ingredientUnits;
  const rows = useMemo(
    () => (ingredient ? liveUnits.filter((row) => row.ingredient_id === ingredient.id && row.deleted !== true) : []),
    [ingredient, liveUnits]
  );

  const pick = (picked: Ingredient) => {
    setIngredient(picked);
    setReferenceDraft(picked.conversion_reference_unit_id ?? '');
    setAdding(false);
    setEditingId(null);
  };

  const takenUnitIds = new Set(rows.map((r) => r.unit_id));

  const saveReference = async () => {
    if (!ingredient) return;
    const id = referenceDraft.trim() === '' ? null : referenceDraft;
    if (id && !lookup.byId(id)) {
      notify(b.eqErrUnitUnknown);
      return;
    }
    await catalogAdmin.saveIngredient({ ...ingredient, conversion_reference_unit_id: id ?? undefined });
    setIngredient({ ...ingredient, conversion_reference_unit_id: id ?? undefined });
    notify(b.eqReferenceSaved);
  };

  const draftToRow = (
    d: RowDraft
  ): { unit_id: string; equivalence: IngredientUnitDoc['equivalence']; active: boolean } | null => {
    const unitId = lookup.byToken(d.unitLabel)?.id;
    if (!unitId) {
      notify(b.eqErrUnitUnknown);
      return null;
    }
    if (takenUnitIds.has(unitId) && editingId === null) {
      notify(b.eqErrUnitTaken);
      return null;
    }
    if (unitId === (ingredient?.conversion_reference_unit_id ?? '')) {
      notify(b.eqErrUnitEqualsRef);
      return null;
    }
    const value = number(d.value);
    if (!Number.isFinite(value) || value <= 0) {
      notify(b.eqErrValue);
      return null;
    }
    const note = d.note.trim();
    return {
      unit_id: unitId,
      equivalence: {
        reference_units_per_unit: value,
        accuracy: d.accuracy,
        ...(note ? { note } : {}),
      },
      active: d.active,
    };
  };

  const saveNew = async () => {
    if (!ingredient) return;
    const row = draftToRow(draft);
    if (!row) return;
    try {
      const doc = catalogAdmin.buildIngredientUnit(ingredient.id, {
        ingredient_id: ingredient.id,
        unit_id: row.unit_id,
        equivalence: row.equivalence,
        ...(row.active ? {} : { active: false }),
      });
      const result = await catalogAdmin.saveIngredientUnit(doc);
      notify(result.ok ? b.eqSaved : b.eqSavedLocal);
      setDraft(emptyDraft(draft.accuracy));
      setAdding(false);
    } catch {
      notify(b.eqErrValue);
    }
  };

  const saveEdit = async (row: IngredientUnitDoc) => {
    const value = number(editDraft.value);
    if (!Number.isFinite(value) || value <= 0) {
      notify(b.eqErrValue);
      return;
    }
    const note = editDraft.note.trim();
    const doc: IngredientUnitDoc = {
      ...row,
      equivalence: { reference_units_per_unit: value, accuracy: editDraft.accuracy, ...(note ? { note } : {}) },
      ...(editDraft.active ? { active: true } : { active: false }),
    };
    const result = await catalogAdmin.saveIngredientUnit(doc);
    notify(result.ok ? b.eqSaved : b.eqSavedLocal);
    setEditingId(null);
  };

  const toggleActive = async (row: IngredientUnitDoc) => {
    const doc: IngredientUnitDoc = { ...row, ...(row.active === false ? { active: true } : { active: false }) };
    const result = await catalogAdmin.saveIngredientUnit(doc);
    notify(result.ok ? b.eqSaved : b.eqSavedLocal);
  };

  const remove = async (row: IngredientUnitDoc) => {
    if (!window.confirm(format(b.eqDeleteConfirm, { unit: unitName(row.unit_id) }))) return;
    const result = await catalogAdmin.removeIngredientUnit(row);
    notify(result.ok ? b.eqDeleted : b.eqSavedLocal);
  };

  const activeUnits = unitOptions.filter((o) => !takenUnitIds.has(lookup.byToken(o.label)?.id ?? ''));

  return (
    <div className="space-y-4 max-w-3xl">
      <div>
        <h2 className="text-base font-bold text-ink">{b.eqTitle}</h2>
        <p className="text-xs text-slate-500 mt-0.5">{b.eqHint}</p>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-card p-4">
        <p className={LABEL}>{b.eqIngredient}</p>
        {ingredient ? (
          <div className="flex items-center justify-between mt-2 gap-2">
            <span className="text-sm font-bold text-ink truncate">
              {getIngredientName(ingredient) || ingredient.id}
            </span>
            <button type="button" className={BTN_GHOST} onClick={() => setIngredient(null)} aria-label={b.eqCancel}>
              <X size={14} /> {b.eqCancel}
            </button>
          </div>
        ) : (
          <IngredientSearch
            ingredients={ingredients}
            onSelect={pick}
            className="mt-2"
            placeholder={b.eqSelectIngredient}
          />
        )}
      </div>

      {!ingredient && <p className="text-xs text-slate-500">{b.eqSelectIngredient}</p>}

      {ingredient && (
        <>
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-card p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className={LABEL}>{b.eqReference}</p>
              <button type="button" className={BTN_MAIN} onClick={saveReference}>
                {b.eqAddSave}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">{b.eqReferenceHint}</p>
            <select value={referenceDraft} onChange={(e) => setReferenceDraft(e.target.value)} className={INPUT}>
              <option value="">—</option>
              {unitOptions.map((o) => (
                <option key={o.label} value={lookup.byToken(o.label)?.id ?? o.label}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className={LABEL}>{b.eqRows}</p>
              <button type="button" className={BTN_MAIN} onClick={() => setAdding(true)}>
                <Plus size={14} /> {b.eqAdd}
              </button>
            </div>

            {rows.length === 0 && !adding && <p className="text-xs text-slate-500">{b.eqEmpty}</p>}

            {adding && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className={LABEL}>{b.eqAddUnit}</p>
                    <select
                      value={draft.unitLabel}
                      onChange={(e) => setDraft({ ...draft, unitLabel: e.target.value })}
                      className={INPUT}
                    >
                      <option value="">—</option>
                      {activeUnits.map((o) => (
                        <option key={o.label} value={o.label}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <p className={LABEL}>{b.eqRowValue}</p>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={draft.value}
                      onChange={(e) => setDraft({ ...draft, value: e.target.value })}
                      className={INPUT}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className={LABEL}>{b.eqRowAccuracy}</p>
                    <select
                      value={draft.accuracy}
                      onChange={(e) => setDraft({ ...draft, accuracy: e.target.value as 'exact' | 'estimated' })}
                      className={INPUT}
                    >
                      <option value="estimated">{b.eqRowEstimated}</option>
                      <option value="exact">{b.eqRowExact}</option>
                    </select>
                  </div>
                  <div>
                    <p className={LABEL}>{b.eqRowNote}</p>
                    <input
                      type="text"
                      value={draft.note}
                      onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                      className={INPUT}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-[11px] text-slate-500">{b.eqActiveToggle}</p>
                  <div className="flex gap-2">
                    <button type="button" className={BTN_GHOST} onClick={() => setAdding(false)}>
                      {b.eqCancel}
                    </button>
                    <button type="button" className={BTN_MAIN} onClick={saveNew}>
                      {b.eqAddSave}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {rows.map((row) => (
                <li key={row.id} className="py-2 space-y-1">
                  {editingId === row.id ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <p className={LABEL}>{b.eqRowValue}</p>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editDraft.value}
                            onChange={(e) => setEditDraft({ ...editDraft, value: e.target.value })}
                            className={INPUT}
                          />
                        </div>
                        <div>
                          <p className={LABEL}>{b.eqRowAccuracy}</p>
                          <select
                            value={editDraft.accuracy}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, accuracy: e.target.value as 'exact' | 'estimated' })
                            }
                            className={INPUT}
                          >
                            <option value="estimated">{b.eqRowEstimated}</option>
                            <option value="exact">{b.eqRowExact}</option>
                          </select>
                        </div>
                        <div>
                          <p className={LABEL}>{b.eqRowNote}</p>
                          <input
                            type="text"
                            value={editDraft.note}
                            onChange={(e) => setEditDraft({ ...editDraft, note: e.target.value })}
                            className={INPUT}
                          />
                        </div>
                      </div>
                      <div className="flex gap-2 justify-end">
                        <button type="button" className={BTN_GHOST} onClick={() => setEditingId(null)}>
                          {b.eqCancel}
                        </button>
                        <button type="button" className={BTN_MAIN} onClick={() => saveEdit(row)}>
                          {b.eqAddSave}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-ink">{unitName(row.unit_id)}</span>
                      {row.equivalence && (
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          1 = {row.equivalence.reference_units_per_unit}{' '}
                          {unitName(ingredient.conversion_reference_unit_id ?? '')}
                          {' · '}
                          {row.equivalence.accuracy === 'exact' ? b.eqRowExact : b.eqRowEstimated}
                        </span>
                      )}
                      {row.equivalence?.note && (
                        <span className="text-[11px] text-slate-400 italic">{row.equivalence.note}</span>
                      )}
                      {row.active === false && <span className="text-[11px] text-slate-400">{b.eqRowInactive}</span>}
                      <span className="flex-1" />
                      <button
                        type="button"
                        className={`${BTN_GHOST} ${row.active === false ? 'opacity-50' : ''}`}
                        onClick={() => toggleActive(row)}
                        title={b.eqActiveToggle}
                        aria-label={row.active === false ? b.eqRowInactive : b.eqRowActive}
                      >
                        <Power size={13} /> {row.active === false ? b.eqRowInactive : b.eqRowActive}
                      </button>
                      <button
                        type="button"
                        className={BTN_GHOST}
                        onClick={() => {
                          setEditingId(row.id);
                          setEditDraft({
                            unitLabel: unitName(row.unit_id),
                            value: String(row.equivalence?.reference_units_per_unit ?? ''),
                            accuracy: row.equivalence?.accuracy ?? 'estimated',
                            note: row.equivalence?.note ?? '',
                            active: row.active !== false,
                          });
                        }}
                      >
                        {b.unitEditNamed.split(' ')[0]}
                      </button>
                      <button
                        type="button"
                        className={`${BTN_GHOST} text-red-600`}
                        onClick={() => remove(row)}
                        aria-label={b.eqDelete}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
