/**
 * Validated correspondence (chef review 26/11 — `preuves/lot-F2-registre-cible-revue-2026-11-26.html`
 * table § 6, corrected by the consolidated framework § 11.16): every unit the code already
 * knows, from its historical label VERBATIM to its target registry identity.
 *
 * Nothing is invented: the labels are the audit a1 materialization, the codes and
 * dimensions come from the validated review table, the factors are read as-is from the
 * code in force. The chef corrections applied here:
 * - the code of the litre is `LITER` (verified by the chef) — the review table left it
 *   « à proposer »;
 * - a `symbol` only for TRUE symbols (`kg`, `g`, `L`, `ml`, `cl`, `dl`) — commercial
 *   descriptions (« barquette (250 g) »…) are NAMES, never symbols (nullable per model);
 * - the French names are NOT declared here: they travel through the global i18n engine
 *   (translation rows keyed by the unit id), never embedded fields.
 *
 * This constant is the MIGRATION correspondence (one-time application, M4) — never a
 * permanent alias mechanism (chef framework: no `unit_aliases`, no equivalent).
 */

/** Target dimension codes (review § A: two standard dimensions, no COUNT dimension). */
export const TARGET_DIMENSION_CODES = ['MASS', 'VOLUME'] as const;
export type TargetDimensionCode = (typeof TARGET_DIMENSION_CODES)[number];

/** One correspondence line: the historical label → its target registry identity. */
export interface UnitCorrespondence {
  /** Historical label, verbatim (the id the current data references is its slug). */
  label: string;
  /** Functional code, English, stable (e.g. KILOGRAM). */
  code: string;
  /** French display name, from the validated review table (the i18n row written by M4). */
  nameFr: string;
  /** True symbol only (kg, g, L, ml, cl, dl); null = no symbol (names carry the rest). */
  symbol: string | null;
  /** Physical dimension code, or null for a counted/commercial unit (no COUNT dimension). */
  dimension: TargetDimensionCode | null;
  /** Exact factor to the dimension base (g or ml), read as-is from the code in force;
   *  null when no standard factor is established (spoons — never invented). */
  baseFactor: number | null;
  /** The dimension base unit of this line (g for MASS, ml for VOLUME) — the two lines
   *  with baseFactor 1 ARE the base units the dimensions point at (two-pass init). */
  isBase?: boolean;
}

/** The validated correspondence, one line per materialized unit (35 — the a1 set). */
export const UNIT_CORRESPONDENCE: readonly UnitCorrespondence[] = [
  { label: 'kg', nameFr: 'Kilogramme', code: 'KILOGRAM', symbol: 'kg', dimension: 'MASS', baseFactor: 1000 },
  { label: 'g', nameFr: 'Gramme', code: 'GRAM', symbol: 'g', dimension: 'MASS', baseFactor: 1, isBase: true },
  { label: 'tête', nameFr: 'Tête', code: 'HEAD', symbol: null, dimension: null, baseFactor: null },
  { label: 'botte', nameFr: 'Botte', code: 'BUNCH', symbol: null, dimension: null, baseFactor: null },
  { label: 'pièce', nameFr: 'Pièce', code: 'PIECE', symbol: null, dimension: null, baseFactor: null },
  {
    label: 'barquette (250 g)',
    nameFr: 'Barquette (250 g)',
    code: 'TRAY_250_G',
    symbol: null,
    dimension: 'MASS',
    baseFactor: 250,
  },
  { label: '100 g', nameFr: 'Paquet de 100 g', code: 'PACK_100_G', symbol: null, dimension: 'MASS', baseFactor: 100 },
  { label: '500 g', nameFr: 'Paquet de 500 g', code: 'PACK_500_G', symbol: null, dimension: 'MASS', baseFactor: 500 },
  { label: 'tranche', nameFr: 'Tranche', code: 'SLICE', symbol: null, dimension: null, baseFactor: null },
  { label: 'boîte', nameFr: 'Boîte', code: 'BOX', symbol: null, dimension: null, baseFactor: null },
  { label: 'L', nameFr: 'Litre', code: 'LITER', symbol: 'L', dimension: 'VOLUME', baseFactor: 1000 },
  { label: 'pot', nameFr: 'Pot', code: 'JAR', symbol: null, dimension: null, baseFactor: null },
  {
    label: 'brique (20 cl)',
    nameFr: 'Brique (20 cl)',
    code: 'BRICK_200_ML',
    symbol: null,
    dimension: 'VOLUME',
    baseFactor: 200,
  },
  { label: '200 g', nameFr: 'Paquet de 200 g', code: 'PACK_200_G', symbol: null, dimension: 'MASS', baseFactor: 200 },
  {
    label: 'paquet (500g)',
    nameFr: 'Paquet (500 g)',
    code: 'PACKAGE_500_G',
    symbol: null,
    dimension: 'MASS',
    baseFactor: 500,
  },
  { label: 'paquet', nameFr: 'Paquet', code: 'PACKAGE', symbol: null, dimension: null, baseFactor: null },
  {
    label: 'paquet (10 pcs)',
    nameFr: 'Paquet de 10 pièces',
    code: 'PACKAGE_10_PIECES',
    symbol: null,
    dimension: null,
    baseFactor: null,
  },
  { label: 'rouleau', nameFr: 'Rouleau', code: 'ROLL', symbol: null, dimension: null, baseFactor: null },
  { label: '250 g', nameFr: 'Paquet de 250 g', code: 'PACK_250_G', symbol: null, dimension: 'MASS', baseFactor: 250 },
  {
    label: 'boîte (250 g)',
    nameFr: 'Boîte (250 g)',
    code: 'BOX_250_G',
    symbol: null,
    dimension: 'MASS',
    baseFactor: 250,
  },
  { label: 'boule', nameFr: 'Boule', code: 'BALL', symbol: null, dimension: null, baseFactor: null },
  { label: 'sachet', nameFr: 'Sachet', code: 'BAG', symbol: null, dimension: null, baseFactor: null },
  {
    label: 'boîte (400 ml)',
    nameFr: 'Boîte (400 ml)',
    code: 'BOX_400_ML',
    symbol: null,
    dimension: 'VOLUME',
    baseFactor: 400,
  },
  {
    label: 'tablette (100 g)',
    nameFr: 'Tablette (100 g)',
    code: 'BAR_100_G',
    symbol: null,
    dimension: 'MASS',
    baseFactor: 100,
  },
  {
    label: 'c.à.s',
    nameFr: 'Cuillère à soupe',
    code: 'TABLESPOON',
    symbol: null,
    dimension: 'VOLUME',
    baseFactor: null,
  },
  { label: 'c.à.c', nameFr: 'Cuillère à café', code: 'TEASPOON', symbol: null, dimension: 'VOLUME', baseFactor: null },
  { label: 'bouteille', nameFr: 'Bouteille', code: 'BOTTLE', symbol: null, dimension: null, baseFactor: null },
  { label: 'pincée', nameFr: 'Pincée', code: 'PINCH', symbol: null, dimension: null, baseFactor: null },
  { label: '50 g', nameFr: 'Paquet de 50 g', code: 'PACK_50_G', symbol: null, dimension: 'MASS', baseFactor: 50 },
  {
    label: 'ml',
    nameFr: 'Millilitre',
    code: 'MILLILITER',
    symbol: 'ml',
    dimension: 'VOLUME',
    baseFactor: 1,
    isBase: true,
  },
  { label: 'cl', nameFr: 'Centilitre', code: 'CENTILITER', symbol: 'cl', dimension: 'VOLUME', baseFactor: 10 },
  { label: 'dl', nameFr: 'Décilitre', code: 'DECILITER', symbol: 'dl', dimension: 'VOLUME', baseFactor: 100 },
  { label: 'feuilles', nameFr: 'Feuilles', code: 'LEAVES', symbol: null, dimension: null, baseFactor: null },
  { label: 'gousses', nameFr: 'Gousses', code: 'CLOVES', symbol: null, dimension: null, baseFactor: null },
  { label: 'verre', nameFr: 'Verre', code: 'GLASS', symbol: null, dimension: null, baseFactor: null },
];

/** The correspondence line of a historical label (verbatim), or null when unknown. */
export const correspondenceOfLabel = (label: string): UnitCorrespondence | null =>
  UNIT_CORRESPONDENCE.find((line) => line.label === label) ?? null;

/** The base-unit line of a dimension (exactly one, `isBase`, factor 1). */
export const baseUnitCorrespondenceOf = (dimension: TargetDimensionCode): UnitCorrespondence | null =>
  UNIT_CORRESPONDENCE.find((line) => line.isBase === true && line.dimension === dimension) ?? null;
