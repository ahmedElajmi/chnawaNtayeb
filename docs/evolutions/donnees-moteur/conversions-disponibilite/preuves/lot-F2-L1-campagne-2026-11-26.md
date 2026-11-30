# Campagne F2-L1 — verdicts de conversion et table mémoïsée (26/11/2026)

> **Objet** : lot **F2-L1** (`conversions-disponibilite`, « Règles core de conversion,
> tables de vérité et mémoïsation ») — implémentation autorisée par le chef le 26/11/2026
> après finalisation du contrat. **Conforme à la politique de preuves (AR-6)** : rapport daté
> distinct, aucune preuve antérieure modifiée. Logs bruts : `.vitest/audit-f2-l1-2026-11-26/`
> et `.vitest/audit-f2-l1-2026-11-26-unit.log` (racine `.vitest/`).

## 1. État du code au moment de la campagne

- Base : `develop` @ **`0c8712b`** (F1 intégré) ; arbre de travail local, **aucun commit**
  (commit du lot sur autorisation distincte).
- Deux mises à jour documentaires de dette F1 du 26/11 (`docs/roadmap.md` § 6,
  `stock-entrees-sync/evolution.md`) présentes dans l'arbre, non commitées (autorisation :
  jamais commitées dans ce lot).

## 2. Livrables du lot (fichiers)

| Fichier | Nature |
|---|---|
| `src/core/units/verdicts.ts` | **Nouveau** — `ConversionResult` (`exact` / `approximate` réservé / `impossible` + raisons typées `incompatible-units` · `unknown-unit` · `invalid-quantity`), `convertRequired` |
| `src/core/units/conversionTable.ts` | **Nouveau** — `createConversionTable` : mémoïsation par paire d'unités (clés `unitLookupKey` + tableaux JSON, sans collision), parses mémoïsés, garde quantité hors cache |
| `src/core/units/units.ts` | **Modifié** — extraction de `relateUnits` / `convertQuantities` (mécanique unique), `areUnitsCompatible` / `convertQuantity` deviennent des **enveloppes** : comportement existant inchangé (tests historiques passés sans modification) |
| `src/core/units/index.ts` | **Modifié** — exports des deux nouveaux modules |
| `verdicts.test.ts` / `conversionTable.test.ts` | **Nouveaux** — tables de vérité, gardes, mémoïsation, stabilité/collision des clés |

## 3. Résultats réels

| Contrôle | Commande | Résultat |
|---|---|---|
| Suites du module | `vitest run src/core/units --project unit` | **66 passés / 0 échec — 4 fichiers** (4 suites existantes inchangées + 2 nouvelles : 27 tests nouveaux) |
| Voie unitaire complète | `vitest run --project unit` | **1 139 passés / 8 ignorés / 0 échec — 116 fichiers** (baseline post-F1 1 112 + 27 ; **zéro régression**) |
| TypeScript | `npx tsc --noEmit` | **exactement les 8 erreurs DT-01** (4× `measure-lot-F1.ts`, 3× `measure-a1-fullcaps.ts`, 1× `lotF1LegacyFixture.test.ts`), aucune nouvelle |
| Architecture (garde) | `vitest run src/core/architecture.test.ts` | **15 passés** — le core reste pur, aucun import interdit |
| Lint ciblé | `npx oxlint src/core/units/` | propre |
| Prettier (6 fichiers du lot) | `prettier --check` | **propre** après formatage des 3 fichiers touchés |

## 4. Garanties démontrées par les tests (contractualisées)

1. Conversions **exactes intra-famille** (g↔kg↔gr, ml↔cl↔dl↔l) et **variantes entre crochets** (« boîte (400 g) » ↔ g — V12 § 11), réutilisation stricte de la mécanique existante (`convertQuantity` : un seul lieu, zéro duplication — la valeur `exact` égale `convertQuantity` sur toute la table de vérité).
2. **Deux choses comptées différentes jamais mélangées** (pièce ↔ botte, boîte ↔ pièce) ; chose comptée ↔ masse **jamais** (aucun poids standard supposé — V12 § 11) ; « c.à.s » ↔ grammes sans densité = impossible.
3. **Impossible jamais silencieuse** : raisons typées (`incompatible-units`, `unknown-unit`, `invalid-quantity`) ; unités incomparables (« c.à.s / bol », vide) = `unknown-unit`, sauf textes identiques (conversion à l'identique — sémantique existante conservée).
4. **Quantités** : non finies (NaN, ±∞) = `invalid-quantity` ; zéro et négatifs convertis mécaniquement, **aucune règle nouvelle** (la validité du signe reste aux validateurs — `validateEntry` rejette déjà ≤ 0) ; arrondi 3 décimales inchangé.
5. **Aucune conversion approchée** : le cas `approximate` est **réservé** (densités 5c.3 — fourniture du chef 🚩) ; un balayage exhaustif de la table de vérité prouve qu'aucune règle de ce lot ne l'émet.
6. **Mémoïsation** : verdict par paire calculé une fois, réutilisé (y compris les `impossible`) ; clés stables et **sans collision** (labels avec `|`, espaces, crochets) ; une quantité non finie **ne peut jamais empoisonner** une paire en cache ; deux tables indépendantes ; parses mémoïsés par texte d'unité.

## 5. Périmètre respecté (limites du lot)

- **Aucune modification du moteur de matching** (`src/core/matching/` intact) ; intégration 6b.2 = **F2-L3**, jamais anticipée.
- **Aucune conversion approchée** implémentée ; densités 5c.3 et corpus 5a non attendus.
- Conception DLC/DDM : **non confirmée dans V12 § 11–12** (voir `evolution.md` § 11) — aucun comportement inventé ; traité au contrat de F2-L2.
- Statuts (échelle 5 dimensions) : décision [VALIDÉE par le chef 26/11] · **code présent** ✔ · **tests exécutés** ✔ (preuves ci-dessus) · **commité** ✘ (autorisation distincte) · livré ✘.
