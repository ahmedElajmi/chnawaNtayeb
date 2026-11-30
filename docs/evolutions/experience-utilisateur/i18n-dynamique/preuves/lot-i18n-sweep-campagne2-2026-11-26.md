# Campagne i18n complémentaire — sweep sur catalogue semé, espace isolé (2026-11-26)

**Objet** : exécution du sweep de migration i18n sur un **espace de données isolé**
(projet émulateur dédié `demo-chnawa-i18n-sweep`, jamais `demo-chnawa-f1`, jamais la
production), semé depuis les **graines commitées du projet** (données historiques réelles).
Campagne portant **uniquement sur la migration i18n** — ni application des références de
conversion, ni M4 (interdits par le cadre de la campagne).

## 1. Provenance des données (documentée, rien d'inventé)

| Donnée | Source (arbre commité) | Volume réel |
|---|---|---|
| Recettes + étapes | `src/core/catalog/seed/initialRecipes.ts` | **119 recettes** (~576 étapes) |
| Ingrédients | `src/core/catalog/seed/initialIngredients.ts` | **118 ingrédients** — exactement l'ensemble audité par a1 |
| Registre des unités | `server/storage/unitRegistrySeed.ts` (M1) | 35 unités, 2 dimensions, 21 alias |
| Catégories | `src/core/categories/builtIn.ts` | 9 catégories d'ingrédients (0 recette : la graine n'en définit pas) |
| Pays + régions | `src/core/accounts/countriesSeed.ts` | 35 pays, **939 régions** imbriquées |
| Traductions présentes/absentes/replis | naturelles (champs vides des graines) | 118 ingrédients sans variante `derja_ar`, descriptions d'unités partielles |

**Aucune traduction ni donnée métier n'a été inventée.** Les 118 ingrédients proviennent
de la même source que l'audit a1 (données historiques réelles du projet).

## 2. Méthode

- Réchauffement par le shim temporaire `tmp-admin-cert-preload.cjs` (jamais commité) ;
  accès par le motif commité `initializeApp({ projectId })` + adaptateur Firestore **réel**
  (`createFirestoreStore`).
- Script de campagne temporaire `scripts/diagnostics/tmp-i18n-sweep-campaign2.ts`
  (jamais commité) : semis → image d'état → sweep ×2 → contrôles ciblés.
- **État de référence archivé avant migration** (`state-seed.json` : toutes les
  collections i18n vides).
- Exécutions proprement séparées dans un dossier d'audit dédié ; **écarts de méthode
  avoués** (§ 6).

## 3. Résultats réels

| Compteur | RUN 1 | RUN 2 (idempotence) |
|---|---|---|
| Recettes / ingrédients / catégories / unités / régions | 119 / 118 / 9 / 35 / 939 | idem |
| **ids d'étapes attribués** | **576** | 0 |
| Étapes sans identifiant (`untaggedSteps`) | **0** | 0 |
| **Lignes écrites** | **3 810** | **0** |
| Lignes sautées (identiques) | 0 | **3 810** |
| Divergences (refusées, pour revue) | 578 | 578 |
| Diffs de vérification | 578 | 578 |
| Éléments en diff | 289 | 289 |

Lignes écrites par collection : `recipe_translations` 357, `recipe_step_translations`
1 728, `ingredient_translations` 354, `category_translations` 36, `unit_translations`
35, `region_translations` 1 300.

**Contrôles ciblés** (`spot-checks.json`) : ligne `ing_tomate/fr` présente (« Tomate ») ;
les **576 étapes portent un id stable `STP_<20 chiffres>`** et leurs lignes se résolvent
(`rec_ojja_merguez` : 4 étapes étiquetées, instruction lue) ; les 118 ingrédients sans
`derja_ar` **n'ont aucune ligne `derja_ar`** — aucun repli copié silencieusement entre
langues.

**Idempotence démontrée sur données réelles** : RUN 2 n'écrit rien (3 810 lignes
sautées), aucun id réattribué, profil de divergences strictement identique.

## 4. Anomalie de conception trouvée et soumise à revue : collision d'ids de régions

**Constat** : 939 régions pour **650 identifiants uniques** — 289 régions partagent
l'identifiant d'une région d'un autre pays (ex. `ce` = « Ceará » au Brésil ET « Centre »
au Cameroun). L'id physique de traduction `TRA_<regionId>-<lang>` **collide** entre pays.

**Conséquence** : pour chaque paire en collision, la ligne de la première région est
écrite, celle de la seconde est **refusée** (divergence — jamais écrasée) : 578 lignes
divergentes et 578 diffs « name » (289 régions non migrées, en attente de décision).

**Options soumises à revue** (aucune appliquée automatiquement) :
1. **Identifiant d'entité qualifié** pour les régions : `<countryId>_<regionId>` (ou
   `:`) — portée limitée au sweep/adaptateurs, aucun changement du modèle `Region` ;
2. **Unicité globale des ids de région** (évolution du modèle `Region` + migration des
   données existantes) — plus lourd, à trancher avec la préparation SQL (la table
   `region_translations` devra de toute façon porter la référence du pays).

Les autres entités (recettes, étapes, ingrédients, catégories, unités) ont des ids
uniques — aucune collision.

## 5. Anomalies de code trouvées et corrigées (bug de vérification, pas de données)

1. `canonical()` incluait le champ `id` du corps — corrigé et **commité** `8648e0e`.
2. `checkRecipeStepTranslations` (cœur) passait **toutes** les lignes d'étapes à chaque
   vérification d'étape → faux « different » (1 371) et faux « doublon » (576) —
   **corrigé** (filtrage par identifiant d'étape dans la fonction du cœur, tests verts
   27/27 i18n+migrations) ; **correction non commitée à ce jour**, soumise à autorisation.
3. Performance : relecture de collection par élément (quadratique) remplacée par un
   instantané unique (même commit de correction, en attente).

## 6. Écarts de méthode avoués

- La première exécution complète (dont la preuve initiale) a été **écrasée par une
  seconde exécution dans le même dossier d'audit** (`audit-i18n-sweep2-2026-11-26`) —
  violation involontaire de la règle « une preuve n'est jamais écrasée ». La campagne
  a été **rejouée intégralement dans un dossier distinct** (`audit-i18n-sweep2-final-2026-11-26`)
  dont les rapports ne sont pas écrasés ; le dossier précédent est conservé tel quel.
- Une **run interrompue** (délai d'attente, O(n²) d'origine) a continué d'écrire en
  arrière-plan : les processus zombie ont été identifiés et terminés, l'espace isolé
  **effacé et re-semé** avant la campagne finale (vérifié : collections i18n vides).

## 7. Artefacts et statuts

- Sorties brutes : `.vitest/audit-i18n-sweep2-final-2026-11-26/` (`state-seed.json`,
  `report-run1.json`, `report-run2.json`, `spot-checks.json`) — non écrasés.
- Rapport présent : ce fichier (daté, distinct — aucune preuve antérieure écrasée).
- Correction de code en attente de commit : `src/core/i18n/sweep.ts` (§ 5.2–5.3).
- Statuts (5 dimensions) : code présent ✓ ; tests exécutés ✓ (1 292 unitaires) ;
  commité : module `56ca076` + canonical `8648e0e` ; **livré : non** (exécution sur les
  données réelles du chef = décision distincte, après tranchage de la collision régions).
