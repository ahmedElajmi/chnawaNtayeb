# Rapport option A — sweep catégories sur jeu représentatif + garde m7 (28/11/2026)

**Objet** : exécution du plan `sweep-categories-option-a-plan-2026-11-28.md` (GO du chef) sur
l'espace **isolé** `demo-chnawa-f2-categories-sweep`. Émulateur local `127.0.0.1:8080`
exclusivement, gardes de projet vérifiées à chaque script, espaces de référence jamais ciblés
par l'amorçage. **État à ce rapport : scénarios 5a et 5b exécutés, preuves présentées —
la purge du scénario 5b est SUSPENDUE au point de contrôle du chef (§ 5).**

## 1. Amorçage du jeu représentatif

| Élément | Résultat |
|---|---|
| Espace vérifié **vide** avant amorçage (4 collections) | PASSÉ |
| Ingredient tree | 9 catégories intégrées stockées verbatim (`BUILT_IN_INGREDIENT_CATEGORIES`, `built_in: true`) |
| Recipe tree | 5 catégories représentatives (`dishes` → `mains`, `soups`, `starters`, `desserts`) — **données de test assumées** : aucun arbre recettes n'existe dans le code (le réel vit au backoffice) ; ids **globalement distincts** de l'arbre ingrédients par construction |
| Traductions | 56 lignes `TRA_<id>-<lang>` (4 langues × 14 catégories) |
| Références | 3 ingrédients de test référençant l'arbre ingrédients (`vegetables`, `fruits`, `meats`) |
| Journal + backup | `bootstrap-log.json`, `backup-no-collision.json` (état sans collision) |

**Anomalie d'amorçage — diagnostiquée et réparée, aucun tiers impliqué** : la première passe a
écrit l'arbre recettes avec des clés localisées (`fr`, `derja`…) au lieu de la forme stockée
(`name_fr`, `name_derja`…) — bug du script d'amorçage lui-même ; les lignes `TRA_` de ces 5
catégories ont perdu leur `name` par ricochet. La séquence des révisions prouve un **écrivain
unique** (aucune écriture étrangère). Le sweep lecture seule a **détecté** les 20 lignes sans
nom et s'est arrêté (le détecteur fait son office) ; le script d'amorçage a été corrigé, les
documents concernés réécrits **en entier** (put sans fusion) et le backup re-capturé. Journal :
`repair-log.json`. Aucune donnée de référence impliquée.

## 2. Sweep sur l'état conforme (après réparation) — 5c « état conforme »

Intersection `5 recipe ids × 9 ingredient ids` : **vide**. Chaque catégorie porte ses lignes
`TRA_` (4 langues, aucune vide) ; les 3 références d'ingrédients résolvent ; **zéro écriture**.
**Conformité non vacuum cette fois** — le détecteur distingue bien l'état conforme (vert) de
l'état conflictuel (arrêt, preuve au § 3).

## 3. Scénario 5a — garde m7 en pur core (zéro écriture, zéro émulateur)

| Cas | Candidat | Résultat |
|---|---|---|
| 5a.1 | id `vegetables` (arbre ingrédients) soumis à l'arbre recettes | refus — `id-taken` ✓ |
| 5a.2 | id `desserts` (arbre recettes) soumis à l'arbre ingrédients | refus — `id-taken` ✓ (symétrique) |
| 5a.3 | id nouveau `salades` | accepté, aucune erreur `id` ✓ |

Preuve : `scenario-5a-core-validation.json`.

## 4. Scénario 5b — collision contrôlée (espace isolé uniquement)

- Injection : `desserts` écrit dans l'arbre **ingrédients** (il vit déjà dans l'arbre
  **recettes**) + 1 ingrédient de test (`ing_test_baklawa`) le référençant.
- **Traductions collatérales NON écrites délibérément** : les ids de lignes `TRA_desserts-<lang>`
  sont **globaux par entité** — les noms de la partie ingrédients sont **journalisés**
  (`scenario-5b-injection.json`) et jamais écrits par-dessus ceux de la partie recettes
  (aucune traduction écrasée — règle du chef).
- **Sweep : collision détectée et signalée** — `collisions.json` isole la divergence avec les
  deux côtés (recettes : `Desserts`, parent `dishes`, ordre 40 ; ingrédients :
  `Desserts (ingrédients)`, racine, ordre 95) ; **arrêt immédiat, aucune correction
  automatique, aucune réécriture** (vérifié par re-lecture : les deux côtés restent intacts,
  la traduction recettes `TRA_desserts-fr` conserve `Desserts`).
- L'ingrédient `ing_test_baklawa → desserts` est conservé comme élément de divergence
  (référence concernée, isolée pour arbitrage).

## 5. Point de contrôle (5b) puis purge GOée — 5c exécuté

**5b (point de contrôle honoré)** : aucune purge avant présentation des preuves au chef ;
l'espace est resté en état conflictuel contrôlé jusqu'au GO explicite de restauration.

**5c (GO du chef, exécuté)** — restauration contrôlée document par document depuis
`backup-no-collision.json` (jamais un simple comptage) :

1. **Préservation préalable des preuves** : les 6 fichiers de preuve vérifiés présents et
   **confrontés à l'état stocké** (collisions.json décrit bien l'état vivant des deux côtés,
   l'ingrédient de test existe, aucune auto-correction n'a eu lieu), puis **copiés** en
   `5c-preserved-*` (originaux intacts octet par octet) ;
2. **Snapshot de l'état conflictuel** avant restauration : `backup-collision-state.json` ;
3. **Restauration** : exactement **2 retraits** par tombstone du store —
   `ingredient_categories/desserts` et `ingredients/ing_test_baklawa` (absents du backup) ;
   tout document survivant comparé au backup et réécrit **en entier** si divergent
   (aucun ne l'était) ; les traductions globales `TRA_` **jamais supprimées ni recréées** ;
   aucune autre collection ni espace touché ;
4. **Vérification finale document par document** (révisions exclues) : chaque collection
   correspond **exactement** au backup ; les 2 documents supplémentaires restent tombstonés
   (jamais ressuscités) ;
5. **Sweep de contrôle** : **vert** — aucune collision, aucune traduction manquante ou vide,
   les 3 références résolvent, intersection conforme (5 × 9 ids), **zéro écriture** pendant
   le sweep.

**Démonstration complète du détecteur** : le même sweep est **vert** sur l'état conforme et
**s'arrête en signalant la divergence** sur l'état conflictuel (5b) — la distinction des deux
états est prouvée par les preuves des deux exécutions.

## 6. Contrôles finaux (exécutés)

| Contrôle | Résultat |
|---|---|
| Espaces de référence intacts (lecture seule) | `demo-chnawa-f1` : units 35 / dimensions 2 / translations 35 / migration 37 / recipes 1 / ingredients 0 — **état 27/11 exact** ; `demo-chnawa-f2-m4-legacy` : units 70 (35 vivantes + 35 tombstones) / dimensions 4 / translations 35 / migration 72 — **état post-M4 exact** |
| Garde de projet | chaque script refuse tout projet autre que le sien ; l'amorçage refuse explicitement les espaces de référence |
| Artefacts | `.vitest/audit-sweep-categories-optiona-2026-11-28/` (15 fichiers : journaux, backups, preuves 5a/5b, dumps) — hors Git |

## 7. Contrôles de sécurité finaux (après 5c)

| Contrôle | Résultat |
|---|---|
| État final conforme vs backup | identité document par document (révisions exclues), 2 extras tombstonés |
| Preuves 5b conservées | originaux intacts + copies `5c-preserved-*` + snapshot `backup-collision-state.json` |
| Espaces de référence M4 intacts | `demo-chnawa-f1` : 35/2/35/37 + `r1` ; `demo-chnawa-f2-m4-legacy` : 70/4/35/72 — réinventaire lecture seule identique aux relevés pré-restauration |
| Écritures | exclusivement dans l'espace isolé (gardes de projet à chaque script) ; aucune écriture distante ; sweep et contrôles de référence en lecture pure |

## 8. Statuts (échelle 5 dimensions)

| Dimension | Statut |
|---|---|
| Décision acceptée | GO du chef 28/11 (option A + plan + purge) |
| Code présent | scripts d'audit dans `.vitest/` (hors Git, jetables) |
| Tests exécutés | OUI — amorçage (+ réparation d'un bug d'amorçage documenté) + 5a + 5b + 5c + sweep final vert |
| Code commité | NON — rapport et plan présentés au chef, périmètre à valider avant commit |
| Fonctionnalité livrée | NON — espace isolé jetable uniquement, données réelles jamais touchées |
