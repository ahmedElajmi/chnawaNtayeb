# Compte rendu consolidé B/C — état des décisions métier (28/11/2026, fin de journée)

**Objet** : synthèse à destination du chef — où en sont les livrables B et C, quelles décisions
métier restent à prononcer sur les 118 ingrédients, quels verrous protègent les données.
**Lecture seule : aucune référence de conversion appliquée, aucune donnée métier modifiée.**

## 1. Chantier C — clôturé sur le plan technique (commits locaux validés)

| Commit | Contenu | Validation |
|---|---|---|
| `5176021` (parent `aa14f5a`) | Lot F2-C : modes d'emplacement, extraction `sumStockQuantities`, sommes exactes/estimées séparées — 7 fichiers | 97 tests verts (baseline), périmètre examiné fichier par fichier (7 réel + 33 Prettier exclus) |
| `f0fdae8` (parent `5176021`) | Matrice C : la couverture exacte puis estimée prouvée prime sur une contribution impossible — 2 fichiers (réordonnancement + 10 tests) | 1 370 passés / 7 skips / 1 échec préexistant `unitAliasesRemoval` ; tsc = 1 erreur DT-01 exacte |

Règles métier désormais en vigueur (code commité) : une entrée impossible ne peut qu'ajouter du
stock — elle n'invalide jamais une couverture prouvée et interdit toujours toute insuffisance
démontrée (`indeterminate / conversion-impossible`, C2 préservé). Les 33 modifications Prettier
B2-bis restent non commitées (chantier distinct). Aucun push/PR/merge.

**Reste ouvert côté C** : rien de fonctionnel. Le portage local préalable dans le worktree D
(non commité) est supersédé par la version validée de C — arbitrage de nettoyage à prononcer
(reprise ou abandon des 2 fichiers modifiés de D), sans effet métier.

## 2. Chantier B — livrable accepté, arbitrages en attente

Livrables (commités sur `docs/f2-coherence-audit` @ `7d47006`) : tableau consolidé final des
118 ingrédients (62 certains / 39 spécifiques / 16 ambigus / 1 non résolu) + proposition de
normalisation des 11 formes de recette non résolues (classes N1–N5).

### Décisions métier attendues du chef (rien d'automatique)

| # | Décision | Périmètre | Impact si GO |
|---|---|---|---|
| 1 | **Validation des 62 références certaines** (unités de référence avec facteur établi du code) | écriture de `conversion_reference_unit_id` en base — opération distincte sous GO | active le quantitatif sur ces ingrédients (conversions exactes, coût, agrégations) |
| 2 | **Arbitrage des 39 équivalences spécifiques** (une par ingrédient, une par une) | `ingredient_units` — valeurs à déclarer par le chef, jamais inventées | conversions par ingrédient (poids d'une pièce/botte/pot…) |
| 3 | **Voie des cuillères (16 ambigus)** : A (facteur standard déclaré au registre) ou B (équivalences par ingrédient) ou maintien sans conversion | 6 c.à.s + 10 c.à.c | aucune conversion tant que non décidé ; **aucun facteur inventé, aucune voie par défaut** |
| 4 | **« c.à.s / L » (huile d'olive)** : réattribution vers `L` ou vers `c.à.s` + équivalence | 1 ingrédient | reste non résolu jusqu'à arbitrage |
| 5 | **Normalisation des 11 formes de recette** : choix de la voie (A règle de lecture / B données / C mixte) + arbitrage N4 (« jaunes » = jaune d'œuf : nouvelle unité comptée, sous-ingrédient, ou parking) | formes de recette | lisibilité du moteur uniquement — **aucun effet quantitatif** (règle verrouillée) |
| 6 | **Nettoyage D** : abandon ou reprise des 2 fichiers de correction C portés localement (supersédés par `f0fdae8`) | worktree D | purement Git |
| 7 | **Contrôle de l'unicité réelle des catégories** : amorçage de données représentatives en émulateur, ou contrôle en base réelle (décision d'accès) | sweep catégories | le sweep émulateur actuel est conforme mais **vacuum** |

### Verrous en vigueur (rappel)

- Public = validé seulement ; aucune référence écrite en base sans GO explicite ;
- aucune équivalence spécifique créée automatiquement ; aucun facteur universel de cuillère ;
- `c.à.s / L` jamais apparié approximativement ; les échecs préexistants (`unitAliasesRemoval`
  — artefact absent du worktree, DT-01 — 1 erreur TS) restent documentés, non masqués.

## 3. État Git (lecture seule, aucun push)

| Branche | HEAD | Non commités |
|---|---|---|
| `docs/f2-coherence-audit` (D) | `7d47006` | 2 fichiers C supersédés + HTML de support B (hors Git volontairement) |
| `feature/conversion-engine-tests` (C) | `f0fdae8` (→ `5176021` → `aa14f5a`) | 33 fichiers Prettier B2-bis |
| `docs/conversion-ingredient-audit` (B) | `aa14f5a` | 2 modifications de l'agent B |

Toutes les branches avancées au-delà de `origin/develop` restent **locales** — aucun push,
PR, merge, release, déploiement.
