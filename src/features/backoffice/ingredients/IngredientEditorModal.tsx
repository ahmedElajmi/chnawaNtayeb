import { localizedField, withLocalizedField } from '@/core/shared';
import { useState } from 'react';
import { ImageOff, X } from 'lucide-react';
import {
  findDuplicateIngredient,
  parseImageUrl,
  validateIngredient,
  ingredientPurchaseUnitLabel,
  type Ingredient,
  type CheckedField,
  type IngredientCategory,
} from '@/core/catalog';
import { unitDisplayLabel } from '@/core/units';
import { useLanguage } from '@/app/providers/LanguageContext';
import { useCloseOnBack } from '@/shared/hooks/useCloseOnBack';
import { useGuardedClose } from '@/shared/hooks/useGuardedClose';
import { ModalShell } from '@/shared/ui/ModalShell';
import { IngredientThumb } from '@/shared/ui/IngredientThumb';
import { LocalizedField } from '@/features/backoffice/ui/LocalizedField';
import { useIngredientCategories } from '@/shared/i18n/useCategoryNames';
import { useContainer, useStore, useUnitRegistryLookup } from '@/app/ContainerContext';
import { format, type BackofficeTexts } from '../i18n/backofficeTexts';
import { useBackofficeText } from '../i18n/useBackofficeText';

const INPUT = 'w-full px-3 py-2 text-xs rounded-lg bg-card border border-slate-200 dark:border-slate-700 mt-1';
const LABEL = 'text-[11px] font-bold text-slate-600 dark:text-slate-300';

/** Starting point of a new ingredient (the id is given when it is created). */
export const NEW_INGREDIENT: Ingredient = {
  id: '',
  name_fr: '',
  name_derja: '',
  name_ar: '',
  category: 'vegetables',
  default_purchase_unit_id: 'kg',
  price_min_tnd: 1,
  price_max_tnd: 2,
};

interface IngredientEditorModalProps {
  ingredient: Ingredient;
  /** Whole catalog, to warn about an ingredient that already exists */
  catalog: Ingredient[];
  /** Receives the validated ingredient (id '' for a new one) */
  onSave: (ingredient: Ingredient) => void;
  onClose: () => void;
}

const priceInput = (value: string) => (value.trim() === '' ? NaN : Number(value.replace(',', '.')));

/** Message of an ingredient refused by the domain rules, told by the field it is about and the values typed. */
function errorMessage(field: CheckedField | undefined, checked: Ingredient, b: BackofficeTexts): string {
  switch (field) {
    case 'name':
      return b.edErrIngredientName;
    case 'unit':
      return ingredientPurchaseUnitLabel(checked).trim()
        ? format(b.edErrUnitPrice, { unit: ingredientPurchaseUnitLabel(checked).trim() })
        : b.edErrUnitRequired;
    case 'unit-unknown':
      return format(b.edErrUnitUnknown, { unit: (checked.default_purchase_unit_id ?? '').trim() });
    case 'price':
      return Number.isFinite(checked.price_min_tnd) && checked.price_min_tnd >= 0 ? b.edErrPriceMax : b.edErrPriceMin;
    default:
      return b.edErrPhoto;
  }
}

/**
 * Create or edit an ingredient: names in the three languages, category, unit,
 * price range and optional photo link, with a live preview of how it looks.
 */
export function IngredientEditorModal({ ingredient, catalog, onSave, onClose }: IngredientEditorModalProps) {
  const { getIngredientName } = useLanguage();
  const b = useBackofficeText();
  // The live central registry (the target-form `units` + the global i18n names): custom
  // units resolve (F2-L2-c). The legacy `unit_aliases` structure was removed (27/11).
  const unitLookup = useUnitRegistryLookup();
  // The RESOLVED name of the purchase unit is what the chef sees and edits (audit D m5):
  // never a raw `UNT_…` id — the registry's i18n name, or the seed's label, or the
  // historical written form when nothing resolves.
  const { unitRegistry, i18n } = useContainer();
  useStore(unitRegistry);
  useStore(i18n);
  const categories = useIngredientCategories();
  const isNew = !ingredient.id;
  // The editor draft carries the WRITTEN form of the purchase unit (the label the chef
  // types and sees); validateIngredient resolves it to the registry id (M2 v2 model).
  // The RESOLVED name of the purchase unit is what the chef sees and edits (audit D m5,
  // adapted to the C contract 29/11): the registry's i18n name, or the seed's label, or
  // the historical written form when nothing resolves.
  const purchaseUnitInfo = unitRegistry.unitOf(ingredient.default_purchase_unit_id ?? '');
  const writtenUnit =
    ingredient.default_purchase_unit_legacy_label ??
    (purchaseUnitInfo ? i18n.textsOf('unit', purchaseUnitInfo.id, 'fr').name || undefined : undefined) ??
    unitDisplayLabel(ingredient.default_purchase_unit_id);
  const baseline: Ingredient = { ...ingredient, default_purchase_unit_id: writtenUnit };
  const [draft, setDraft] = useState<Ingredient>(baseline);
  const [minText, setMinText] = useState(String(ingredient.price_min_tnd));
  const [maxText, setMaxText] = useState(String(ingredient.price_max_tnd));
  const [error, setError] = useState<string | null>(null);
  useCloseOnBack(true, onClose);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(baseline) ||
    minText !== String(ingredient.price_min_tnd) ||
    maxText !== String(ingredient.price_max_tnd);
  const dismiss = useGuardedClose(dirty, onClose, b.edDiscardIngredient);
  const set = (patch: Partial<Ingredient>) => setDraft((d) => ({ ...d, ...patch }));

  const title = isNew ? b.edNewIngredient : format(b.edEditNamed, { name: getIngredientName(ingredient) });
  const photo = parseImageUrl(draft.image_url);
  const preview: Ingredient = { ...draft, image_url: photo ?? undefined };
  // Two ingredients with the same French name would be impossible to tell apart in the recipes
  const duplicate = findDuplicateIngredient(draft.name_fr, catalog, ingredient.id || undefined);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed: Ingredient = { ...draft, price_min_tnd: priceInput(minText), price_max_tnd: priceInput(maxText) };
    const checked = validateIngredient(typed, unitLookup);
    if (!checked.ok) setError(errorMessage(checked.field, typed, b));
    else if (duplicate) setError(format(b.edIngredientExists, { name: getIngredientName(duplicate) }));
    else onSave(checked.value);
  };

  return (
    <ModalShell onDismiss={dismiss}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-xl bg-surface rounded-2xl border border-line p-5 sm:p-6 shadow-2xl text-ink"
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
          <LocalizedField
            label={b.edIngredientName}
            frenchRequired
            value={localizedField(draft, 'name')}
            onChange={(v) => setDraft((d) => withLocalizedField(d, 'name', v))}
            invalid={!!duplicate}
          />
          {duplicate && (
            <p className="-mt-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              {format(b.edIngredientExistsShort, { name: getIngredientName(duplicate) })}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className={LABEL}>
              {b.edCategory}
              <select
                value={draft.category}
                onChange={(e) => set({ category: e.target.value as IngredientCategory })}
                className={INPUT}
              >
                {categories.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className={LABEL}>
              {b.edPurchaseUnit}
              <input
                type="text"
                value={draft.default_purchase_unit_id ?? ''}
                onChange={(e) => set({ default_purchase_unit_id: e.target.value })}
                placeholder={b.edUnitPlaceholder}
                className={INPUT}
                required
              />
            </label>
            <label className={LABEL}>
              {b.edPriceMin}
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                min="0"
                value={minText}
                onChange={(e) => setMinText(e.target.value)}
                className={INPUT}
              />
            </label>
            <label className={LABEL}>
              {b.edPriceMax}
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                min="0"
                value={maxText}
                onChange={(e) => setMaxText(e.target.value)}
                className={INPUT}
              />
            </label>
          </div>
          <p className="-mt-2 text-[11px] text-ink-muted">{b.edPriceHint}</p>

          <div className="space-y-2">
            <label className={`block ${LABEL}`}>
              {b.edPhotoOptional}
              <input
                type="url"
                inputMode="url"
                value={draft.image_url ?? ''}
                onChange={(e) => set({ image_url: e.target.value })}
                placeholder="https://..."
                className={INPUT}
              />
            </label>
            {/* Live preview: exactly what the public screens will show */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-card border border-line">
              <IngredientThumb key={preview.image_url ?? 'none'} ingredient={preview} size="lg" />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-bold text-ink truncate">{getIngredientName(draft) || b.edPreview}</p>
                <p className="text-[11px] text-ink-muted">{photo ? b.edIngredientPhotoOk : b.edIngredientNoPhoto}</p>
                {photo === null && (
                  <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    <ImageOff className="w-3.5 h-3.5" /> {b.edInvalidLink}
                  </p>
                )}
                {draft.image_url && (
                  <button
                    type="button"
                    onClick={() => set({ image_url: '' })}
                    className="block text-[11px] font-semibold text-accent-text hover:underline"
                  >
                    {b.edRemovePhoto}
                  </button>
                )}
              </div>
            </div>
          </div>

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
              {isNew ? b.edAddToCatalog : b.save}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
}
