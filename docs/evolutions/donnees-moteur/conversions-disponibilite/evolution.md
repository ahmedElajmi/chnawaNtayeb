# Conversions & disponibilité (F2)

> Ids : F2 (≈ 5c.3 + 6b.2 + 6b.7b), phases 5c/6b · Famille : donnees-moteur ·
> Statut : conception validée, **implémentation non commencée** ; chaîne F1 → **F2** → F3 ·
> Mise à jour : Étape C (21/11/2026)

## 1. Objectifs et périmètre

Règles de conversion des quantités (exact / approchée marquée / impossible), disponibilité réelle
des ingrédients et gestion des produits épuisés ; la « quantité vérifiée ». Rend le moteur honnête :
un verdict n'est jamais appuyé sur une quantité inconnue ou une conversion douteuse.

## 2. Contexte et état initial

Le moteur actuel ignore quantités et unités (frigo = ensemble d'ids) et ne connaît que 3 statuts.
La conception de remplacement est écrite (V12 § 11–12, transférée verbatim dans
`moteur-matching/analyses/v12-partie-4-moteur.md`) ; les modèles d'entrées du frigo sont livrés
(F1).

## 3. Fonctionnalités et règles métier

- Conversions **entre alias de la même famille** uniquement (g ↔ kg, ml ↔ l) ; deux choses comptées
  différentes (pièce, botte, c.à.s) ne se mélangent jamais — règle en vigueur `@/core/units`,
  renvoi `docs/solution/domaine.md` (§ units).
- Conversion **exacte / approximative marquée / impossible** — la réponse approximative apparaît
  explicitement dans le verdict, jamais silencieuse.
- Épuisement : une entrée `permanent` épuisée temporairement n'est pas « disponible ».
- « Quantité vérifiée » : présence seule = disponible sans quantité ; quantité connue = vérifiable ;
  jamais de quantité inventée par le scan.

## 4. Décisions et arbitrages

| Id               | Décision                                                                                                              | Statut                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| B-F1-2 (recoupe) | `permanent` réservé aux ingrédients de base et épices, liste contrôlée par le core                                    | ACQUISE (stock-entrees-sync) |
| D2               | Bornes des niveaux : constantes configurables, bornes actuelles maintenues ; réévaluation seulement avec le corpus 5a | ACQUISE                      |
| Non-décision     | « quantités jamais obligatoires » — font foi                                                                          | confirmée                    |

## 5. Architecture, contrats, modèles

Règles de conversion derrière le registre d'unités (`@/core/units`, `UnitInfo` avec `kind`
obligatoire, /admin › Ingrédients › Unités) ; conversions consommées par l'allocation du moteur
(6b.4) ; les entrées du frigo (F1) fournissent quantités facultatives et DLC. Aucun changement de
schéma hors entrées (F1).

## 6. Dépendances

- **Prérequis** : F1 (entrées livrées) — chaîne stricte F1 → F2 → F3.
- **Contrats partagés** : registre d'unités, enveloppes d'entrées, mémoïsation des conversions
  (6b.2), index par ingrédient/variante.
- **Débloque** : F3 (allocation), E4 (frigo & courses UI honnêtes).
- **6b.7b** : la transposition du modèle frigo sur le fournisseur migré se fait **après** la
  revalidation du sync sur SQL (précision 6b — revalidation sync SQL **précède** la transposition).

## 7. Contraintes sécurité/performance

Conversions memoïsées hors boucle ; p95 en deçà des budgets intermédiaires (6b.2) ; aucune
dérive vers un moteur SQL spécifique (règles portables Firestore/SQL).

## 8. Étapes de réalisation et critères d'acceptation

1. Règles core de conversion/disponibilité, testées (tables de vérité).
2. Intégration 6b.2 (étapes 0–2 : filtres, exact, précision, mémoïsation).
   Critères : conversion impossible jamais silencieuse ; « sous réserve » jamais appuyé sur une
   quantité inconnue ; p95 dans les budgets.

## 9. Stratégie de tests

Tables de vérité (unités × familles), tests de verdict, tests anti-double-consommation (avec F3),
harnais de mesure (5a.3).

## 10. Preuves disponibles

Conception : `moteur-matching/analyses/v12-partie-4-moteur.md` (V12 § 11–12),
`plan17-section-11-phase-5c.md`. **Lot F2-L1 (26/11/2026)** : `preuves/lot-F2-L1-campagne-2026-11-26.md`
— suites du module 66/66, voie unitaire **1 139 / 8 / 0 — 116 fichiers** (zéro régression),
tsc = 8 erreurs DT-01 exactes, garde d'architecture verte, Prettier propre ; arbre non commité.

## 11. État réel d'avancement, points ouverts, prochaines étapes

- **F2-L1 : implémenté et testé le 26/11/2026** (code présent + tests exécutés ; **non commité**
  — commit sur autorisation distincte, jamais livré) : verdicts de conversion
  (`src/core/units/verdicts.ts` — `exact` / `approximate` **réservé** / `impossible` avec raisons
  typées) et table mémoïsée (`conversionTable.ts`, mécanique unique restée dans `units.ts` via
  `relateUnits`/`convertQuantities`, enveloppes existantes inchangées). Tables de vérité
  unités × familles ; deux choses comptées différentes jamais mélangées ; aucune conversion
  approchée émise (densités 5c.3 — fourniture du chef 🚩 — hors lot, jamais supposée) ;
  quantités non finies = `invalid-quantity`, zéro/négatifs convertis mécaniquement (aucune
  règle nouvelle ; la validité du signe reste aux validateurs) ; clés de table stables et
  sans collision ; quantité hors cache (jamais empoisonnée).
- **F2-L2 : contrat finalisé, EN ATTENTE DE VALIDATION du chef** (implémentation non commencée) :
  règles retranscrites de V12 § 11–12 (états du stock par ingrédient — disponible confirmé /
  quantité inconnue / partiellement disponible / manquant / incertain ; présence seule
  partagée jamais « vérifiée » ; épuisement : entrée `permanent` avec `exhausted_at` non
  disponible tant que non réactivée ; aucune quantité inventée). **Constat documentaire** :
  V12 § 11–12 ne définit **pas** la conséquence de disponibilité d'une DLC/DDM dépassée
  (mentionnées comme réglage futur et comme priorité d'allocation F3) — **le comportement
  DLC/DDM reste à arbitrer avant L2**, jamais supposé. `expiry_type` confirmé : `'DLC' | 'DDM'`
  (validation F1). Agrégation : mêmes ingrédient/unité/famille compatibles seulement ;
  `verifiedTotal` incapable de produire un total « fiable » si une condition manque.
- Bornes finales à réévaluer avec le corpus 5a (D2, fourniture chef 🚩).

### 11.1 GO global F2 et intégration ciblée des contrats d'interface (26/11/2026)

**GO global F2 reçu du chef** (exécution selon le plan opérationnel consolidé corrigé ; push,
PR, merge, release et nettoyages restent soumis à autorisations distinctes). Branche de travail
`feature/f2-conversions-availability` créée depuis `develop` @ `0c8712b` (arbre identique à
`fix/stock-sync-integrity` @ `dd7e245`, vérifié par `git diff HEAD origin/develop` vide).

**Contrats d'interface figés avant le démarrage des trois voies parallèles** (code présent,
tests exécutés, non commité à la clôture de cette section) :

- **CT-A1** — `src/core/units/conversionContext.ts` : `IngredientConversionContext`
  (référence `referenceUnitId` facultative, équivalences `IngredientEquivalence` — une seule
  par couple (ingrédient, unité), `accuracy` `exact`/`estimated`, note facultative),
  `allowedUnitIds` (unité autorisée sans équivalence = présence seule) ; relecture de toute
  donnée externe par `parseIngredientConversionContext` ; **règle de cohérence appliquée** :
  des équivalences sans référence sont refusées (`reference_units_per_unit` serait dépourvu de
  sens) — décision technique dérivée des arbitrages validés, signalée ici.
- **CT-A2** — `src/core/units/registry.ts` : `UnitRecord`/`RegistryUnitLookup` (contrat),
  `createMemoryRegistry` (implémentation mémoire de la voie B) et `validateUnitRegistry`
  (intégrité C3/C4 : une base par dimension, facteur de base = 1, facteurs positifs finis,
  alias uniques après normalisation via `unitLookupKey`, ids valides et uniques) ;
  classification appliquée (correction du chef) : **deux dimensions standard** (masse base g,
  volume base ml) ; les cuillères sont des unités de **volume sans facteur établi** (aucun
  facteur inventé — `standardFactor` retourne null, la conversion en masse reste spécifique à
  l'ingrédient) ; unités comptées **sans dimension** ; « c.à.s / L » **ne devient pas d'unité** ;
  **règle d'identité** : toute unité connue — dimensionnée, comptée, désactivée — est
  convertible vers elle-même avec le facteur exact **1** ; désactivation (C4) = garde de
  configuration, jamais de garde de conversion (les ids historiques restent résolvables).
- **CT-A3** — `src/core/units/conversionService.ts` : `convertWithIngredient` (fonction pure,
  signature du plan) + `createIngredientConversionService` (mémoïsation par exécution,
  **deux espaces de noms** : standard par paire d'unités partagé, spécifique par
  (ingrédient, paire) jamais partagé) ; priorité **identité → standard (registre) → standard
  (mécanique F2-L1, source unique `relateUnits`/`convertQuantities`) → spécifique via la
  référence (résolution par côté : identité → jambe standard → équivalence) → impossible** ;
  propagation de l'estimation (composé `estimated` dès qu'une jambe l'est, jamais présenté
  exact) ; raisons impossibles typées (`IngredientImpossibleReason` = raisons F2-L1 +
  `no-equivalence` — **règle appliquée** : quand les deux unités sont connues du registre sans
  chemin utilisable, la raison est `no-equivalence` (configuration manquante), les raisons
  textuelles restant pour les unités inconnues — décision technique dérivée, signalée) ;
  **contrat F2-L1 inchangé** : le verdict F2-L1 (`verdicts.ts`) n'est pas modifié ; le service
  expose son propre type `IngredientConversionResult` (`exact` au format F2-L1
  `{ verdict: 'exact', value }`, `estimated`, `impossible`), `approximate` reste réservé.
- **CT-C1** — cloisonnement stock (règle documentée, sans code) : la voie C est seule
  propriétaire de `src/core/kitchen/entries.ts` (+ tests) ; les voies A/B n'y touchent jamais.
- **Garde-fou disponibilité** (clarification du chef) : `quantitativeAnalysisAllowed`
  (CT-A1) est la décision de mode unique ; le service ne conclut jamais sur la disponibilité —
  une conversion identité réussie n'autorise aucune conclusion quantitative ; tests
  d'anti-contournement inclus (garde vérifié avec le même contexte qu'une identité réussie,
  y compris pour un besoin écrit dans l'unité même du stock).

**Campagne ciblée d'intégration** (26/11/2026) : suites du module units **111/111** (45 tests
nouveaux : `conversionContext.test.ts` 12, `registry.test.ts` 12, `conversionService.test.ts` 21) ; voie unitaire complète **1 184 passés / 8 sautés (skips préexistants) — 121 fichiers** ;
tsc = **8 erreurs DT-01 exactes** (aucune nouvelle) ; oxlint propre ; Prettier propre ; garde
d'architecture 15/15. Preuves : sortie Vitest de cette session (logs de la campagne ciblée).

**Décisions nouvelles enregistrées** (techniques, dérivées des arbitrages validés — aucune
décision métier nouvelle) : équivalences exigent une référence (CT-A1) ; raison
`no-equivalence` pour les couples connus sans chemin (CT-A3) ; type distinct
`IngredientConversionResult` côté service (le contrat F2-L1 reste intact) ; cuillères enregistrées
volume-sans-facteur (dérivation du code existant, aucune valeur inventée).

### 11.2 Lot F2-L2-a3 — retrait complet des DLC/DDM et migration M3 (26/11/2026, voie C)

**Décision appliquée (validée)** : suppression **complète** des DLC/DDM (champs, modèle,
validation, données) ; les expirations des **sessions d'authentification** (`expires_at` des
routes auth et passerelles HTTP) sont une notion distincte — **jamais touchées** (vérifié :
occurrences intactes) ; les sémantiques F1 de `permanent`/`exhausted_at` sont conservées
intégralement (C6).

**Implémentation** (code présent, tests exécutés, non commité à la clôture de cette section) :

- `src/core/kitchen/entries.ts` : champs `expires_at`/`expiry_type` retirés du modèle
  `StockEntry` ; validation (`checkStockEntryStructure`) nettoyée (le couple requis, le
  refus horodaté et la garde `permanent`+expiry disparaissent — `isCalendarDate` reste
  requis pour `exhausted_at`, aucun helper supprimé) ; `parseEnvelopeEntry` ne copie plus
  ces champs — **un document ancien reste valide à la lecture et les propriétés sont
  abandonnées (jamais réémises)** ; commentaire de `stockDerivedPresence` actualisé.
- **Migration M3** — `stripRetiredExpiryProperties(raw)` (fonction pure du core, même
  fonction partagée client/serveur) : suppression **exclusive** des deux propriétés des
  entrées actives d'une section brute — tout le reste voyage verbatim (versions, stubs,
  tombstones, notes) ; **réexécutable sans dommage** (no-op et même référence quand rien
  n'est à retirer) ; appliquée **au serveur** (`server/routes/kitchenRoutes.ts`, base de
  fusion `mergeSections`, avant `parseStockSection`) — tout document converge à la
  prochaine écriture, combiné aux parseurs (un push ou une restauration ne peut jamais
  réémettre les propriétés) ; un document dormant non repoussé conserve ses données
  (jamais perdues, jamais réémises) — stratégie validée.
- Tests : `entries.test.ts` — tests DLC/DDM remplacés (lecture d'un document ancien valide
  et abandon des propriétés ; garde `permanent`+quantité seule) ; nouvelle suite M3
  (suppression exacte des deux propriétés, verbatim ailleurs, tombstones intacts,
  `permanent`/`exhausted_at` intacts, réexécution no-op, chemin serveur strip→parse).

**Contrôles** : suites kitchen + backup **178/178**, module entries 95/95, voie unitaire
complète **1 188 passés / 8 skips préexistants** ; tsc = **8 erreurs DT-01 exactes**
(aucune nouvelle) ; oxlint 0 ; Prettier propre. Sauvegardes : `parseBackup` lit le stock via
`parseStockSectionUnbounded` — les propriétés des sauvegardes anciennes sont ignorées puis
disparaissent (jamais réémises) — conforme au dossier de conception (§ 7 du rapport
précédent). Périmètre strict : aucune occurrence DLC/DDM ne subsiste dans le modèle stock,
les sessions auth restent inchangées.

### 11.3 Voie B — dérivation de la graine du registre (F2-L2-a, 26/11/2026)

**Décision appliquée (validée, arbitrage graines)** : matérialisation des unités, alias et
facteurs **déjà présents dans le code**, sans invention. Sources uniques relues, jamais
redéclarées : `MASS`/`VOLUME` de `units.ts` (exportées à cet effet — commentaire actualisé,
mécanique inchangée), `BUILTIN_UNIT_OPTIONS`, catalogue intégré (libellés d'achat réels).

**Implémentation** (code présent, tests exécutés, commit en cours) :

- `src/core/units/registrySeed.ts` — `deriveUnitRegistrySeed()` : dérivation **déterministe**
  (même code = même graine, testé) ; règles documentées dans le fichier :
  - **deux dimensions standard** (masse base g, volume base ml) ; un facteur = une unité —
    l'id canonique est la clé la plus courte (égalité : ordre lexicographique), les autres
    graphies deviennent des **alias** (`gr`→g, `litre`/`litres`→l) ;
  - **les cuillères (c.à.s, c.à.c) sont des unités de volume SANS facteur établi**
    (classification explicite placée **avant** la classification par parse — le parseur
    texte les lit comme comptées ; aucun facteur inventé, `standardFactor` retourne null,
    la conversion en masse reste spécifique à l'ingrédient) ;
  - unités comptées/commerciales sans dimension ; libellés d'achat composés
    (« 500 g », « boîte (400 ml) », « barquette (250 g) »…) = unités propres à facteur
    exact (matérialisation, **jamais de fusion par coïncidence de facteurs**) ;
  - **« c.à.s / L » n'est jamais une unité** (présence seule, arbitrage) ;
  - tout libellé en usage résout (`byToken`) : chaque libellé ≠ id devient un alias.
- Tests `registrySeed.test.ts` (11) : intégrité **C3 par construction**
  (`validateUnitRegistry` = zéro problème), déterminisme, base unique par dimension,
  tables matérialisées, cuillères volume-sans-facteur, comptées sans dimension, facteurs
  composés exacts (500 g→0,5 kg ; boîte (400 ml)→0,4 l), « c.à.s / L » jamais unité,
  **résolution de chaque libellé d'achat du catalogue intégré (seule exception : « c.à.s / L »)**,
  alias de chaque libellé, règle d'identité sur toute la graine.

**Contrôles** : module units **122/122** ; voie unitaire complète **1 199 passés / 8 skips
préexistants** ; tsc = **8 erreurs DT-01 exactes** ; oxlint 0 ; Prettier propre ; garde
d'architecture 15/15. Enseignement d'implémentation consigné : le parseur texte lit « c.à.s »
comme chose comptée (singularisation « c.à. ») — la classification du registre prime
explicitement (correction du chef), d'où la dérivation ordonnée en conséquence.

### 11.4 Voie B — persistance du registre (F2-L2-a, 26/11/2026)

**Implémentation** (code présent, tests exécutés, commit en cours) :

- `src/core/units/info.ts` — `UnitDimension` (type unique, deux dimensions standard, jamais
  « count ») ; `UnitInfo` enrichi des champs registre (`dimension`, `factor_to_base`,
  `active` — optionnels, rétrocompatibles) ; `parseStoredUnitInfo` les relit (document
  incohérent = rejeté, jamais réparé silencieusement — C3) ; **tolérance de lecture** : une
  unité de registre non décrite est acceptée (description vide conservée, jamais de texte
  par défaut) — l'écriture backoffice reste exigeante (`validateUnitInfo`, nouveaux
  problèmes `factor-without-dimension` / `factor-not-positive-finite` /
  `dimension-invalid`) ; `registryRecordOf` (mapping explicite UnitInfo → CT-A2).
- `src/core/units/persistence.ts` — documents `UnitDimensionDoc` (`unit_dimensions`),
  `IngredientUnitDoc` (`ingredient_units`, id déterministe `ingredientUnitId` =
  `iu_<ingrédient>_<unité>`, équivalence facultative — présence seule quand absente,
  jamais une quantité) ; parsers (`parseStoredUnitDimension`/
  `parseStoredIngredientUnit` + pluriels) et validations (`validateIngredientUnit` —
  l'existence croisée des collections reste à l'appelant). **`UnitAliasDoc` et la
  collection `unit_aliases` ont été SUPPRIMÉS** (décision du chef 26-27/11 : plus aucun
  mécanisme d'alias persisté — résolution runtime par id, code, symbole, noms localisés
  i18n et jetons du seed ; voir les preuves `unit-aliases-*`) — les parsers et
  validations de l'alias ont disparu avec eux.
- `server/storage/collections.ts` — trois nouvelles collections (lecture publique,
  écriture publisher, parse du domaine) ; le parse d'`units` évolué reste
  `parseStoredUnitInfo`.
- `src/app/container.ts` — trois collections synchronisées (mécanisme commun :
  `SyncedCollectionStore` + caches IndexedDB, version DB 6) exposées via
  `container.unitRegistry` ; `src/infrastructure/indexeddb/indexedDbCollectionCache.ts` —
  trois noms ajoutés (stores créés à l'upgrade, existants conservés).
- `firestore.rules` — trois matchs (lecture publique, écriture `canPublish()` + id valide
  - écriture versionnée) ; l'amorçage serveur M1 passe par l'SDK admin (hors règles).
- **Migration M1** — `server/storage/unitRegistrySeed.ts` (`seedUnitRegistry`, branché dans
  `createDataStore` pour Firestore **et** SQL) : dimensions créées une fois (fr :
  « Masse »/« Volume », derja/ar laissées au backoffice) ; `units` existants **conservés
  (ids et contenu éditorial intacts — arbitrage 3)**, seuls les champs registre manquants
  sont complétés, correspondance par id puis par clé de libellé normalisée ; unités
  manquantes créées (description vide) ; alias créés une fois (id = slug du libellé,
  jamais de doublon C3) ; **réexécutable sans dommage** (relance = no-op, testé).
- Tests : `server/storage/unitRegistrySeed.test.ts` (4, store réel en mémoire — M1 sur
  données **réellement persistées**) ; `info.test.ts` mis à jour (tolérance de lecture,
  description vide conservée).

**Contrôles** : voie unitaire **1 203 passés / 8 skips préexistants** ; voie émulateur
complète **54/54** (réchauffée, protocole documenté, `tmp-admin-cert-preload`) ; tsc =
**8 erreurs DT-01 exactes** ; oxlint 0 ; Prettier propre. Reste à venir dans la voie B :
M2 (renommage `unit_default`), audit global des références (a1 — revue unique du chef
🚩), changement protégé de référence (b), backoffice (c).

### 11.5 Voie B — F2-L2-a2 : renommage `unit_default` → `default_purchase_unit_id` (26/11/2026)

**Décision appliquée (validée)** : renommage complet du champ, ancien champ toujours lisible
(compatibilité), migration M2 **séparée**, valeur transportée **verbatim** — jamais convertie,
jamais devinée (la correspondance libellé → id de registre relève de l'audit a1, après revue
unique du chef).

**Implémentation** (code présent, tests exécutés, commit en cours) :

- `src/core/catalog/types.ts` — `Ingredient.default_purchase_unit_id` (commentaire : origine
  du renommage, valeur transitoire = libellé écrit, réécrit en id de registre par a1).
- **Migration M2** — `migrateIngredientPurchaseUnit` (`migrations.ts`, fonction dédiée,
  appliquée par `parseStoredIngredient` — entrée unique des documents stockés, base et
  sauvegarde) : déplace `unit_default` → `default_purchase_unit_id`, **réexécutable** (no-op,
  même référence quand le nouveau champ est présent), l'ancien champ **jamais réémis**,
  test d'aller-retour de sauvegarde ajouté (`backup.test.ts` : fichier ancien relu, champ
  déplacé, nom hérité disparu).
- Usages migrés (mécanique complète, vérifiée par grep : **zéro occurrence hors migration**
  dans `src/` et `server/`) : `validation.ts` (`validateIngredient`, `parseStoredIngredient`),
  `costEstimate.ts` (signature de `hasImplausibleUnitPrice` en `{ unit, price_max_tnd }`),
  `health.ts`, `grocery/budget.ts`, `review/parts.ts` (copie d'atelier), `review/rules.ts`,
  `registrySeed.ts`, graines (`initialIngredients.ts`, 118 libellés), backoffice (éditeur,
  liste, cellule de revue, recherche, éditeur de recettes), frigo, courses, `server/seo.ts`,
  script suivi `seed-lot262.ts` (fichier commité au lot 2.6.2). **Exclusion délibérée** :
  `server/routes/lotF1LegacyFixture.test.ts` (fichier DT-01 gelé) conserve sa forme héritée
  `unit_default` — c'est exactement le chemin de compatibilité M2 que le parseur doit accepter.
- Tests : M2 dédiés (déplacement verbatim, jamais réémis, réexécution no-op, ni-ni inchangé,
  migration prix au-dessus) ; sauvegarde aller-retour ; suites serveur mises à jour.

**Compléments M2 du 26/11 (questions du chef, sécurité avant audit a1)** : deux champs de
transition ajoutés au modèle `Ingredient` (`types.ts`) —
`default_purchase_unit_legacy_label` (libellé historique préservé par l'application d'audit
a1, **jamais interprété, jamais converti, jamais inventé**, jamais écrit par M2) et
`conversion_reference_unit_id` (référence de conversion, **absente tant que l'audit n'est pas
validé** — jamais déduite de `default_purchase_unit_id`) ; M2 testé pour ne **jamais créer**
ces champs et pour les **conserver verbatim** quand un document les porte (2 tests). État
réel documenté : en attendant a1, `default_purchase_unit_id` contient le libellé écrit
(transition, documenté dans le type) ; la validation FK s'applique à partir de
l'application d'audit (aucune validation FK active avant — fait, pas une régression :
le champ est nouveau) ; aucune correspondance approximative n'existe (aucun code de
mapping libellé→id en dehors de la résolution de graine, grep vérifié).

**Contrôles** : voie unitaire **1 208 passés / 8 skips préexistants** ; voie émulateur
complète **54/54** (réchauffée) ; tsc = **8 erreurs DT-01 exactes** (aucune nouvelle ;
lotF1LegacyFixture reste à 1, inchangé) ; oxlint 0 ; Prettier propre ; garde d'architecture
15/15. Notes d'implémentation : fausse alerte d'architecture réglée (commentaire
« document. » capté par la garde des API navigateur — reformulé) ; la sonde historique
committée `seed-lot262.ts` est suivie par le dépôt (hors liste AR-4) et suit le renommage.

## 12. Provenance

V12 § 11–12 (analyses de moteur-matching) · plan 17 § 11 (5c) · reorientation F2 · registre
dissous dans `docs/roadmap.md`. Sources transférées (extraits verbatim à étendue indiquée), puis supprimées au nettoyage autorisé après contrôle de non-perte.

### 11.6 Voie B — M2 v2 : modèle sécurisé « id de registre ou null » (26/11/2026, consigne du chef)

**Consigne appliquée** : `default_purchase_unit_id` contient **uniquement un identifiant
réel du registre ou `null`** ; les anciens libellés sont conservés **verbatim** dans
`default_purchase_unit_legacy_label`. Documents déjà migrés (v1), sauvegardes historiques
et idempotence préservés, aucune donnée perdue.

**Implémentation** (code présent, tests exécutés, commit `5694aa9`) :

- **Résolution exacte** : résolveur de graine (`seedUnitLookup` — dérivation déterministe
  du code existant, matérialisée par M1) : `byId` puis `byToken` (libellé/alias) ; aucune
  correspondance approximative ou inventée ; libellé inconnu → `null` + libellé verbatim.
- **M2 v2** (`migrateIngredientPurchaseUnit(stored, resolve?)`, `migrations.ts`) :
  idempotence par présence du champ de transition (même référence) ; convergence des
  documents v1 (libellé → id + héritage verbatim) ; document sans aucune donnée d'unité →
  `null` explicite ; `unit_default` jamais réémis ; `conversion_reference_unit_id` jamais
  écrit ni déduit (voyage verbatim).
- **Modèle** : `Ingredient.default_purchase_unit_id: string | null` (types.ts, commentaires
  mis à jour) ; `parseStoredIngredient` : id null OU texte non vide, héritage et référence
  non vides si présents.
- **Validation FK exacte** (`validateIngredient`) : l'unité écrite doit résoudre vers une
  unité du registre central (id ou libellé/alias exact) — unité inconnue refusée (nouveau
  code de champ `unit-unknown`, traduit en 4 langues backoffice) ; aucune invention.
- **Affichage et conversions** : `ingredientPurchaseUnitLabel` (libellé du registre de l'id
  courant, repli héritage si non résolu) ; `unitDisplayLabel` (id → libellé, pure graine) ;
  `unitRelationFactor` (registry.ts : identité + facteurs standard, id OU libellé des deux
  côtés) ; `purchaseUnits` registre-aware avec repli texte (libellés hors registre) — les
  coûts et budgets ne divergent jamais entre slug et libellé. Affichage UI et lignes de
  courses portent le **libellé** (éditeur, liste, cellule de revue, recherche, frigo,
  courses, SEO serveur, éditeur de recettes).
- **Graine** : les 118 ingrédients intégrés réécrits mécaniquement (script temporaire
  exécuté puis supprimé) : id = résolution exacte du libellé, libellé historique verbatim ;
  **« c.à.s / L » → `null` + libellé verbatim** (arbitrage chef : présence seule). La
  dérivation de graine lit désormais `default_purchase_unit_legacy_label ?? …`.
- **Portée du résolveur par défaut (limite documentée)** : basé sur la graine ; les unités
  personnalisées ajoutées après M1 ne résolvent que via le registre vivant (branchement
  prévu au lot F2-L2-c) — en attendant elles résolvent à `null` (présence seule,
  récupérables par l'audit a1), jamais inventées.

**Contrôles** : voie unitaire **1 213 passés / 8 skips préexistants** ; voie émulateur
complète **54/54** (réchauffée) ; tsc = **8 erreurs DT-01 exactes** ; oxlint 0 ; Prettier
propre ; architecture 15/15 ; lotF1LegacyFixture inchangé (DT-01 = 1).

### 11.7 Audit a1 — table consolidée des références (26/11/2026, présentée pour la revue unique du chef 🚩)

**Périmètre audité** (environnements réellement disponibles — phase de tests/stabilisation,
aucune base de production supposée) :

- **Catalogue intégré** : les 118 ingrédients, audit complet (script temporaire exécuté
  puis supprimé, dérivation pure de la graine).
- **Données persistées des environnements de test** : l'émulateur Firestore (v1.19.8,
  127.0.0.1:8080) a été interrogé en direct sur les 4 projets existants (`chnowa-ntayeb`,
  `demo-chnawa`, `demo-chnawa-f1`, `demo-test`) — la collection `ingredients` est **vide**
  dans tous les cas (aucune donnée d'ingrédient créée par le super admin dans un
  environnement atteignable) ; aucun export Firestore persistant n'existe sur la machine
  (`~/.cache/firebase/emulators` ne contient que le jar). **L'audit couvre donc la
  totalité des données d'ingrédients réellement disponibles.** Si des données locales
  (IndexedDB d'un navigateur de développement) existent, elles convergent via M2 v2 à la
  prochaine écriture et l'audit s'appliquera identiquement.

**Résultats** (table présentée dans `preuves/lot-F2-L2-a1-table-revue-2026-11-26.html`) :

- 29 libellés d'achat distincts, dont **28 résolus exactement** vers l'identifiant du
  registre central (identité ou alias exact — `unitIdFromLabel` du libellé écrit, ex.
  « pièce » → `piece`, « 100 g » → `100-g`, « paquet (500g) » → `paquet-500g`) ;
- **1 non résolu** : « c.à.s / L » (Huile d'olive tunisienne) — id `null`, libellé verbatim
  conservé, présence seule jusqu'à détermination manuelle (arbitrage validé : jamais une
  unité) ;
- registre central : 35 unités, 21 alias d'écriture, intégrité C3 vérifiée par les tests
  de la graine ;
- classification : masse (base g), volume (base ml, cuillères sans facteur établi),
  comptée (sans dimension) — aucune fusion par coïncidence de facteurs.

**Statut : table PRÉSENTÉE, aucune référence appliquée au-delà de la mécanique M2 v2
(resolutions exactes ordonnées par le chef au point 1 de sa consigne du 26/11) ; la
correction éventuelle de toute correspondance se fait après la revue, en réexécutant la
dérivation unique (source unique = code existant, aucune invention).**

### 11.8 Voie A — F2-L2-d : agrégation honnête des disponibilités (26/11/2026)

**Implémentation** (code présent, tests exécutés, commit en cours) :

- **Module** `src/core/kitchen/availability.ts` (TypeScript pur, horloge/aléatoire sans
  objet) — verdict honnête d'un besoin contre le stock, source unique de conversion =
  service ingredient-aware CT-A3, garde de mode = `quantitativeAnalysisAllowed` CT-A1.
- **Quatre conclusions, jamais fusionnées** : `confirmed` (couverture exacte ou présence
  seule suffisante) / `estimated` (couverture via approximation **marquée**, jamais
  silencieuse) / `insufficient-demonstrated` (la **seule** conclusion qui peut dire
  « manquant » : conversion exacte qui prouve l'insuffisance, absence totale ou épuisement
  explicite) / `indeterminate` (quantité inconnue, conversion impossible, estimation
  sous le besoin, analyse quantitative non permise — **jamais « missing »**, correction C2
  validée par le chef).
- **Règle non-borne** (validée) : une estimation — et une quantité inconnue — **ne
  démontrent jamais une insuffisance** ; seules les conversions exactes et
  l'absence/l'épuisement explicite le peuvent.
- **Deux modes** : analyse quantitative permise (contexte avec `referenceUnitId`) vs
  présence seule — l'absence reste démontrée quel que soit le mode.
- **Agrégation recette** : la conclusion honnête la plus défavorable l'emporte
  (confirmed < estimated < indeterminate < insufficient-demonstrated) ; compteurs par
  conclusion ; comparaison dans l'unité du besoin ; entrées multiples additionnées,
  exact/approximé/inconnu suivis séparément.
- **Tests** : `availability.test.ts` (12) — absente/épuisée, présence seule, exact
  suffisant/insuffisant, estimé suffisant, estimé sous le besoin → indéterminé, entrée
  sans quantité → indéterminé, conversion impossible → indéterminé, garde de mode,
  agrégation et C2.

**Contrôles** : voie unitaire **1 225 passés / 8 skips préexistants** ; voie émulateur
complète **54/54** (réchauffée) ; tsc = **8 erreurs DT-01 exactes** ; oxlint 0 ; Prettier
propre.

### 11.9 Voie B — F2-L2-b : changement protégé de l'unité de référence (26/11/2026)

**Implémentation** (code présent, tests exécutés, commit en cours) :

- **Module** `src/core/catalog/referenceChange.ts` — la référence est l'unité à laquelle
  se rapportent toutes les équivalences configurées de l'ingrédient ; la changer change
  leur **signification** : le changement est protégé (garanties validées par le chef).
- **`previewReferenceChange`** : prévisualisation exacte — quelles équivalences deviennent
  inutilisables (jamais recalculées, jamais inventées), référence suivante résolue
  **exactement** contre le registre central (id ou libellé exact ; inconnu → refus, null).
- **`applyReferenceChange`** : refus **avant toute écriture** — `unknown-reference`
  (FK exacte), `no-change` (même référence : rien n'est écrit pour rien),
  `unconfirmed-losses` (les équivalences invalidées ne sont abandonnées qu'avec une
  confirmation explicite) ; application = nouvel état + **enregistrement d'audit**
  produit atomiquement (ancienne/nouvelle référence, unités invalidées, instant
  **injecté** — domaine pur) ; l'appelant persiste l'audit (une seule table, revue du
  chef). Les équivalences sont abandonnées, **jamais recalculées**.
- **Tests** : `referenceChange.test.ts` (7) — refus FK, prévisualisation, aucune perte
  non confirmée, application confirmée + audit, application sans perte.

**Limites documentées** : la concurrence d'écriture (`written_at`) et la persistance de la
table d'audit sont du ressort de la frontière d'écriture (serveur/frontière de collection)
et du lot F2-L2-c (backoffice) — le cœur produit l'état et l'audit, la frontière garantit
l'atomicité de la paire (ingrédient + audit) et la détection d'écriture concurrente.

### 11.10 Voie B — F2-L2-c (1re incrémentation) : branchement du registre vivant (26/11/2026)

**Implémentation** (code présent, tests exécutés, commit en cours) :

- **`useUnitRegistryLookup`** (ContainerContext) : le registre central (forme cible
  `units`) composé en un `RegistryUnitLookup` vivant, avec la **graine toujours
  fusionnée** (les unités intégrées restent résolubles pendant le chargement du registre
  ou si une unité personnalisée est retirée) ; une définition vivante gagne sur la graine
  (facteur affiné par le super admin). Suivi réactif (reconstruit quand les collections
  changent).
- **`validateIngredient`** : le lookup du registre est **injectable** (défaut = graine) —
  la FK exacte s'exerce désormais sur le **registre vivant** dans le backoffice :
  l'éditeur d'ingrédient passe `useUnitRegistryLookup()` ; une unité personnalisée
  enregistrée dans /admin › Ingrédients › Unités résout immédiatement ; une unité
  inconnue reste refusée (jamais approximée, jamais inventée).
- **Contrôles** : voie unitaire **1 232 passés / 8 skips** ; émulateur **54/54** ;
  tsc = 8 DT-01 ; oxlint 0 ; Prettier propre ; architecture 15/15.

**Suite du lot c (ouvert)** : gestion des équivalences par ingrédient (`ingredient_units`)
et de l'unité de référence dans le backoffice (consomme le cœur F2-L2-b : prévisualisation,
confirmation, audit) — utile après l'application de l'audit a1 (les références sont
actuellement `null`) ; branchement du résolveur vivant aux frontières serveur
(`server/storage/collections.ts`) pour les documents portant des ids personnalisés.

### 11.11 Voie A — F2-L3 : le verdict quantitatif honnête franchit la frontière du moteur (26/11/2026)

**Implémentation** (code présent, tests exécutés, commit en cours) :

- **Pont** `src/core/matching/quantitative.ts` (TypeScript pur) :
  `ingredientConversionContextOf` / `buildConversionContexts` (contextes CT-A1 construits
  depuis `conversion_reference_unit_id` + `ingredient_units`, les deux graphies de champs
  acceptées, équivalence invalide **jamais convertie en facteur** — présence seule),
  `stockNeedsOf` (besoins quantifiés, facultatifs exclus), `indexStockEntries` (entrées
  actives indexées ; un ingrédient épuisé compte comme explicitement vide, avec entrée ou
  sans), `assessRecipeAvailability` (agrégation F2-L2-d).
- **Moteur** (`engine.ts`) : `MatchContext` accepte `stock`, `exhaustedIds`, `unitDocs` et
  `lookup` (graine par défaut, registre vivant injectable) ; `analyzeRecipe` attache
  l'**évaluation honnête** (`RecipeAnalysis.availability`) quand le stock est fourni.
  **Aucune décision ne change** : les tiers restent présence-seule (l'allocation est F3,
  6b) — le verdict circule comme précision exploitable par l'interface et F3.
- **Honnêteté vérifiée** : ingrédient sans référence → `indeterminate`
  (`quantitative-not-allowed`), jamais « manquant » (C2) ; rien n'est prétendu quand le
  stock n'est pas fourni (`availability` absent).
- **Tests** : `quantitative.test.ts` (9) + intégration moteur (2, `engine.test.ts`) —
  présence seule, contextes, FK des équivalences, couverture exacte, insuffisance exacte,
  C2, épuisement, index du stock, chaîne moteur.

**Observation flake contractuel** (consignée, anomalie maintenue ouverte) : pendant la
qualification de ce lot, une exécution de la voie émulateur a rapporté **1 échec non
reproduit** ; l'exécution complète immédiatement relancée passe **54/54**. Le flake
documenté (2 échecs historiques) reste ouvert — jamais déclaré résolu.

**Contrôles** : voie unitaire **1 243 passés / 8 skips préexistants** ; voie émulateur
complète **54/54** (réchauffée, après observation flake) ; tsc = **8 erreurs DT-01
exactes** ; oxlint 0 ; Prettier propre.

### 11.12 Voie B — résolveur serveur : non-dégradation des ids validés (26/11/2026)

**Risque traité** : un identifiant d'unité personnalisée validé par le registre vivant à
l'écriture (F2-L2-c) mais inconnu de la graine aurait été **dégradé** (`null` + héritage)
à chaque relecture serveur — perte de la référence côté mémoire et risque d'écriture
dégradée.

**Décision appliquée** (règle du résolveur par défaut, `migrations.ts`) : une valeur déjà
au format id (`UNIT_ID_PATTERN`) non résoluble par la graine est **conservée telle
quelle** — elle a été validée par la FK vivante à la frontière d'écriture ; la relecture
ne dégrade jamais une donnée validée ; l'audit a1 signale tout id pendant. Une valeur
**non-id** (libellé) inconnue reste résolue via la graine ou `null` + libellé verbatim.
Aucune correspondance approximative ; le branchement d'un résolveur vivant côté serveur
restera possible sans changer le contrat (le parseur accepte un résolveur injectable).

**Tests** : non-dégradation id conservé (sans héritage inventé) + libellé non-id → `null`
verbatim (2 assertions nouvelles, `migrations.test.ts` 16/16).

**Contrôles** : voie unitaire **1 244 passés / 8 skips préexistants** ; tsc = 8 DT-01 ;
oxlint 0 ; Prettier propre.

### 11.13 Campagne Q2 — fin de la voie B (26/11/2026)

Qualification complète exécutée et archivée : rapport daté
`preuves/lot-F2-Q2-campagne-2026-11-26.md`, sorties brutes
`.vitest/audit-f2-q2-2026-11-26/`. Résultats : unitaire **1 244 / 8 skips**, émulateur
**54/54**, tsc **8 DT-01 exactes**, oxlint 0, Prettier propre sur le périmètre F2,
architecture 15/15. Écarts Prettier préexistants à la base consignés hors périmètre
(dette, non corrigée — pollution de diff évitée) ; flake contractuel observé une fois
(non reproduit), anomalie maintenue ouverte.

### 11.14 Revue unique a1 — table consolidée complète présentée au chef (26/11/2026) 🚩

Table présentée (`preuves/lot-F2-L2-a1-revue-consolidee-2026-11-26.html`, rendue au chef) :
les 118 ingrédients intégrés avec libellé historique verbatim, identifiant exact proposé
du registre, libellé d'affichage, classe (masse base g / volume base ml / comptée sans
dimension), facteur, **justification de dérivation** (source unique = code existant :
identité exacte, table de facteurs `MASS`/`VOLUME`, alias exact, ou graine du catalogue —
aucune invention) et **certitude** (exacte pour les 28 libellés résolus ; non résolu pour
« c.à.s / L » — présence seule, id `null`, détermination manuelle attendue).

**Vérifications jointes à la présentation** :

- **0 ingrédient supplémentaire** dans les environnements de développement, test et
  stabilisation (émulateur v1.19.8 interrogé en direct sur les 4 projets accessibles :
  collection `ingredients` vide partout ; aucun export persistant sur la machine) ;
- **`conversion_reference_unit_id` : 0 occurrence** dans les données — aucune unité de
  référence quantitative n'est proposée ni déduite de l'unité d'achat (consigne du chef,
  rappel respecté) ;
- application des références : **suspendue à la validation du chef** (aucune écriture
  au-delà de la mécanique M2 v2 déjà ordonnée).

**Décision attendue** : validation (ou correction) des correspondances par le chef ; à
défaut de correction, les correspondances exactes dérivées du code font foi et
l'application se poursuit (les corrections éventuelles se réexécutent via la dérivation
unique, jamais en éditant les données à la main).

### 11.15 Registre central — orientation corrigée du chef : analyse de conformité, modèle cible, audit a1 révisé (26/11/2026) 🚩

**Document de revue** : `preuves/lot-F2-registre-cible-revue-2026-11-26.html` (analyse
complète + tableau a1 révisé). Aucune modification du code ou des données — analyses
d'abord (§ 8 de la consigne).

**Faits établis (lecture directe de l'arbre)** :

- **Conformité du modèle actuel** : les ids d'unités sont des **slugs dérivés du libellé**
  (`unitIdFromLabel`, `UNIT_ID_PATTERN` minuscules) — `kg`, `piece`, `boite-250-g` sont des
  **slugs utilisés comme identifiants techniques**, ni codes fonctionnels ni valeurs
  arbitraires (vérification demandée par le chef, aucune requalification) ; pas de champ
  `code`, pas de `symbol` ; `unit_aliases` existe (M1) ; pas de `base_unit_id` sur les
  dimensions ; `ingredient_units` en id déterministe `iu_…`, équivalences relatives à LA
  référence de l'ingrédient, collection jamais peuplée ; génération d'ids **artisanale**
  (`createId` = horodatage base36 + 4 caractères aléatoires — courses, `custom_ing_…`,
  planning) ; entrées du frigo en ids déterministes (F1) ; règles Firestore `isValidId`
  acceptent déjà `UNT_…` (majuscules OK ≤ 128).
- **Architecture i18n globale (validée le 18/11)** : orientation **validée, rien
  d'implémenté** (dossier `experience-utilisateur/i18n-dynamique`) ; convention en
  vigueur = `LANGUAGES` + champs embarqués `<champ>_<langue>` (`pickLocalized`) — les noms
  d'entités sont persistés **en base en champs par langue** ; catalogues cibles inexistants
  (D-15 ouvert ; la référence native `i18n.js` des maquettes ne contient que des textes
  d'interface, aucune unité) ; cible = registre des langues en base + tables de traduction
  relationnelles par entité (jamais de JSON, jamais d'EAV), dépend de A.3 + D-15.
- **Générateur** : `nanoid@3.3.20` déjà résolu dans l'arbre ; comparaison Nano ID
  (customAlphabet numérique) vs UUID v4 vs CUID2 menée sur les critères demandés
  (aléa, collision, taille, format, compatibilité, hors ligne, concurrence) —
  **recommandation : Nano ID, 20 chiffres (~66 bits), préfixes `UNT_`/`DIM_`/`IUN_`
  (proposés ; `ING_`/`REC_` réservés à un lot distinct), générateur centralisé injectable,
  unicité au stockage + régénération bornée en cas de collision, pas de compteur frontend,
  `createId` remplacé**.
- **Modèle cible corrigé** (A–F, documenté dans le document de revue) : dimensions avec
  `base_unit_id` (initialisation en deux passes — circularité), unités `code`+`symbol`+
  `dimension_id`+`base_factor`+`is_active`, **suppression de `unit_aliases`** (résolution
  runtime dérivée de symbole/code/noms localisés, correspondances historiques = migration
  unique, jamais des alias permanents), **pas de `unit_translations`** (noms via i18n :
  Phase 1 champs embarqués convention en vigueur, Phase 2 tables relationnelles par code
  `units.KILOGRAM` quand le lot i18n atterrit), `ingredient_units` avec **référence par
  ligne** (repli documenté = référence de l'ingrédient), unicité du couple au stockage ;
  ingrédients : les deux références distinctes, jamais de fallback ; règles de conversion
  inchangées + enrichissement proposé au changement de référence (conversion automatique
  quand mathématiquement possible).
- **Impacts** : migration **M4** proposée (création des entités cibles + réécriture des
  références slug → `UNT_…` par une correspondance **transitoire de migration**, jamais
  des alias permanents ; réexécutable, additive/réversible, retour arrière, aller-retour
  des sauvegardes testé) ; `UNIT_ID_PATTERN` à élargir ; résolutions à brancher sur
  (symbole, code, noms localisés) ; cache serveur à mettre à jour ; IndexedDB recopié par
  le sync ; entrées du frigo non affectées (libellés).

**Audit a1 révisé** : tableau complet dans le document de revue — libellé historique,
id actuel (fait), id technique cible (généré à l'application, jamais pré-écrit), code
fonctionnel proposé (36 unités, ex. `KILOGRAM`, `PIECE`, `TABLESPOON`…), symbole proposé,
nom fr (Phase 1), dimension, facteur relevé tel quel, nombre d'ingrédients, justification
et certitude ; « c.à.s / L » **reste non résolu** (présence seule) ; **aucune référence de
conversion appliquée** avant la revue et validation du tableau corrigé.

**Décisions attendues** : (1) générateur ; (2) modèle cible A–F ; (3) codes fonctionnels
et symboles ; (4) migration M4 ; (5) GO d'implémentation puis re-présentation du tableau
final avant application. Les campagnes Q2 et leurs preuves sont préservées (non relancées).

### 11.16 Cadre de référence consolidé validé par le chef (26/11/2026) — corrections et arbitrages

Le message du chef du 26/11 fait foi pour la suite ; en cas de contradiction, ses décisions
prévalent. Corrections et arbitrages par rapport aux propositions antérieures :

1. **Générateur validé** : Nano ID, alphabet numérique, suffixe 20 chiffres, préfixes
   `UNT_`/`DIM_`/`IUN_`, générateur centralisé injectable, unicité au stockage +
   régénération bornée en cas de collision ; pas d'identifiants séquentiels ; `nanoid`
   déclaré en dépendance directe, compatibilité vérifiée sur les environnements réels.
   `ING_`/`REC_` hors périmètre F2.
2. **i18n — décision structurante, remplace la Phase 1/Phase 2** : la solution globale est
   mise en place **directement** (persistance en base, partagée par toutes les entités) ;
   **plus jamais de champs embarqués** (`name_fr`…) — supprimés après migration et
   vérification exhaustive ; pas de double système ni de fallback silencieux ; inventaire
   global ; opérations centralisées ; migration sans perte, idempotente, traçable.
3. **Registre des unités validé** : `unit_dimensions` (id, code, base_unit_id, is_active),
   `units` (id, code, symbol **nullable**, dimension_id **nullable**, base_factor
   **nullable**, is_active) ; symboles = véritables symboles seulement (`kg`, `g`, `L`,
   `ml`) — les descriptions commerciales (« barquette (250 g) »…) sont des noms, pas des
   symboles ; code `LITER` pour le litre (vérifié) ; pas de COUNT sans justification ;
   facteurs et dimensions actuels non modifiés sans justification documentée.
4. **Pas de `unit_aliases`** ni de mécanisme équivalent sous un autre nom ; correspondance
   unique et certaine = résoluble automatiquement, ambiguë = non résolue ; pas de couche
   de résolution de texte libre sans besoin réel.
5. **Références de conversion : une seule par ingrédient** — `conversion_reference_unit_id`
   appartient à `ingredients` ; **le `reference_unit_id` par ligne proposé antérieurement
   n'est PAS validé** (retiré) ; une seule config par couple ; jamais de déduction depuis
   l'unité d'achat ; présence seule si référence absente.
6. **Changement de référence** : conversion automatique des équivalences quand
   mathématiquement possible, validation explicite sinon, avertissement des pertes,
   jamais d'écrasement silencieux, atomique autant que possible.
7. **Agrégation précisée** : `confirmed_sum` = contributions exactes seulement ;
   `estimated_sum` indicatif, jamais une borne garantie ; insuffisance démontrée seulement
   quand besoin ET toutes les contributions pertinentes sont exacts (module F2-L2-d à
   aligner).
8. **M4 idempotence stricte** : correspondance durable `old_id → new_id` (artefact de
   migration, jamais un alias fonctionnel), réutilisée à chaque réexécution (jamais de
   nouvel id pour une unité déjà migrée), rollback et traçabilité, FK vérifiées avant/après,
   jamais de réécriture partielle, tests Firestore et SQLite, sauvegardes historiques
   testées, données persistées de test vérifiées, retour arrière documenté.
9. **Audit** : aucune référence appliquée automatiquement ; tableau corrigé avant
   application ; `c.à.s / L` non résolu tant que sa signification n'est pas établie.
10. **Performance** : caches limités à l'exécution, aucune contamination entre
    ingrédients, aucun cache mutable global ; preuves mesurables.
11. **Anomalies maintenues ouvertes** : DT-01, DT-05, X-08, AR-4, B2-bis, SC-10, flake de
    contrat Q2 — jamais clôturées sur une seule absence de reproduction.

### 11.17 Nettoyage des régions historiques et clôture du chantier A (27–28/11/2026)

Séquence exécutée dans l'espace d'émulation isolé `demo-chnawa-i18n-sweep` (preuves :
`preuves/region-orphelines-*.md` + artefacts `.vitest/audit-region-orphans-2026-11-27/`) :

1. **Orphelines régions** : 328 lignes de `region_translations` classées orphelines
   (164 anciens ids partagés) — correspondance par pays démontrée **164/164** (fr et ar
   verbatim sur les régions qualifiées vivantes) ; diagnostic corrigé : les 328 lignes
   sont les traductions de **164 entités vivantes non référencées** (les 10 ids IT/ML
   `88`, `82`, `1`–`8` sont des ids légitimes mono-pays, jamais partagés — faux positif
   d'audit documenté et corrigé, traçabilité conservée).
2. **Préflight** : dump intégral testé (round-trip mémoire OK), scan transversal de
   toutes les collections = **0 référence étrangère** aux 164 ids (exclusions
   documentées : `entity_id` légitimes, `old_id` de l'artefact, champs `language` —
   ids `fr`/`ar` coïncident avec des codes de langue) ; restauration réelle testée dans
   un espace isolé (328/328, 164/164, fidélité hors révision technique).
3. **Marquage** (GO limité) : 328/328 marqués `deleted: true`, 0 écriture hors
   périmètre, idempotence RUN3 = 0 écriture ; comparaisons réconciliées (full-byte =
   révisions seules ; contenu = 0 divergence) ; compteurs RUN1/RUN2 non persistés,
   limite tracée (`provenanceNote`).
4. **Purge physique** (GO explicite) : 328/328 supprimés, 0 résiduel, 1 878 documents
   restants (= 2 206 − 328), **11/11 collections protégées byte-stable** (régions
   intégrées de `countries`, `migration_region_ids` 453 entrées, IT/ML), RUN2 = 0 ;
   anomalie : aucune. Réversibilité par le backup pré-purge + restauration testée.
5. **Commits documentaires** (branche `feature/f2-conversions-availability`, aucun
   push/PR) : `fa2472c`, `7d26de3`, `379433b`, `3eac751`, `aa14f5a`, **`478822a`
   (clôture du chantier A)**.

**Chantiers parallèles en cours (GO global, worktrees distincts)** : B
(`docs/conversion-ingredient-audit` — audit consolidé des 118 ingrédients, lecture
seule sur les données), C (`feature/conversion-engine-tests` — moteur conversions +
tests, aucune donnée en base). Aucun commit de chantier sans GO du chef ; aucune
référence de conversion appliquée en base ; `c.à.s / L` reste non résolu.

### 11.18 Bascule stricte du 27/11 consignée + audit transversal de cohérence F2 et corrections GOées (chantier D, 28/11/2026)

**Consignation de la décision du chef du 27/11 (bascule stricte)** — était restée
uniquement dans les commentaires de code (`container.ts`, `UnitRegistryStore`,
`CatalogAdmin`) : les documents `units` et `unit_dimensions` sont lus **en forme cible
seulement** (aucun repli d'époque, aucun double système, aucune lecture durable des
deux formes) ; un document d'époque est invisible jusqu'à la migration de son espace.

**Audit transversal** (rapport : `preuves/audit-transversal-coherence-f2-2026-11-28.md`,
lecture seule, aucune donnée métier, aucun émulateur) : 2 critiques, 3 majeurs/moyen,
8 mineurs, 5 incohérences documentaires, reproductions sur adaptateur mémoire.

**Corrections appliquées (GO du chef 28/11, code présent, tests exécutés)** :

- **C1** — le parse serveur des endpoints `/api/data/units*` et
  `/api/data/unit_dimensions*` passe en **forme cible strictement** (symétrique de la
  bascule client) : un document d'époque est refusé à la frontière
  (`invalid_document`), jamais requalifié. **Précondition consignée** : M4 doit avoir
  tourné sur l'espace avant que la bascule serve ses écritures.
- **C2** — M4 : la chaîne `base_unit_id` n'est plus écrasée par `undefined` (les liens
  issus des documents d'époque convertis gagnent ; les créations de correspondance ne
  complètent que les codes manquants). Test représentatif ajouté : séquence complète
  M1 → M4 sur les 35 unités, intégrité vide, liens GRAM/MILLILITER vérifiés.
- **M1** — l'amorçage au démarrage est **gated sur l'état M4** : dès qu'une unité cible
  `UNT_…` vit dans `units`, M1 n'écrit plus rien (aucune résurrection des documents
  retirés, marqueurs de suppression préservés) ; testé sur 3 redémarrages simulés.
- **M2** — la validation cuisine (`/api/kitchen`) résout une unité écrite par id, code,
  symbole et **noms localisés** (`unit_translations`), unités intégrées toujours
  fusionnées ; test adapté au monde cible (unité `BOWL` reconnue par son nom i18n).
- **M3** — `useCategoryNames` consulte l'engin i18n **d'abord**, repli transitoire sur
  les champs embarqués (même règle que `LanguageContext`), jusqu'à leur suppression.
- **m4** — les ids physiques `TRA_<entityId>-<lang>` sont construits **uniquement** par
  le core (`translationDocId` / `translationRowDoc`) : application et migration M4.
- **m5** — `unitDescriptionIndex` (mécanisme mort) retiré du core et de ses tests ; le
  registre vivant expose `resolveName` et son lookup résout les **noms localisés**
  comme formes écrites (jetons runtime, rien de stocké) ; l'éditeur d'ingrédient
  affiche le nom résolu, jamais un id brut `UNT_…`.
- **m6** — M4 retire les documents de **dimension** d'époque (`mass`/`volume`)
  après vérification de leur remplacement cible (même discipline que les unités :
  vérifié puis marqué supprimé, backup en repli ; compteur `legacyDimensionsRemoved`).
- **m7** — **unicité globale des ids de catégorie** entre les deux arbres (décision du
  chef, symétrie « Option 2 » des régions) : `validateCategory` refuse un id déjà pris
  dans l'autre arbre (problème `id-taken` traduit dans les 4 langues) ; les deux stores
  se croisent dans le conteneur. **Collisions historiques** : aucune déductible du code
  (l'arbre recettes est vide d'intégrées) ; les données réelles restent à vérifier lors
  de la campagne sweep — une collision y serait signalée en **divergence** (jamais
  écrasée silencieusement) et attendrait une décision de correction d'id.
- **m8/m9** — `I18nStore` maintient un **index par entity_id** (une passe par changement,
  plus de filtrage de collection par appel) et son `start()` est **idempotent** (le
  premier appelant possède l'arrêt ; plus de double abonnement App/registre).
- **m10** — `unit_aliases` est déclarée au registre serveur en accès **server only** :
  la migration de suppression reste portable (table créée par `ensureSchema` sur SQL,
  exécution vérifiée sur SQL vierge) et `/api/data` ne la sert ni en lecture ni en
  écriture ; entrée à retirer à la fin du cycle de suppression.
- **m11** — l'ordre **sweep avant M4 pour les unités** est verrouillé : le sweep ignore
  les documents déjà en forme cible et le compte explicitement
  (`unitsAlreadyTargetForm`) au lieu d'une « convergence » muette.

**Documentation alignée** : `backoffice.md` § Unités (éditeur cible), `produit.md` §
Langues et `interface.md` § Langues (encadrés de transition), `roadmap.md` (état F2,
DT-01 = 1 erreur), commentaire `firestore.rules` `units`.

**Campagne M4 post-corrections (GO du chef 28/11, exécutée, PASSED)** — rapport :
`preuves/m4-campagne-c2-rapport-2026-11-28.md` ; plan : `preuves/m4-campagne-c2-plan-2026-11-28.md`
(archivé). Émulateur local `127.0.0.1:8080` exclusivement, projet épinglé vérifié,
pre-campagne lecture seule (inventaires conformes, backup vérifié par round-trip),
arrêt à la première anomalie — **aucune anomalie rencontrée**.

- **Espace A** `demo-chnawa-f1` (déjà migré) : état du 27/11 confirmé (35/2/35/37,
  recette `r1`, 0 document d'époque vivant, 0 `unit_aliases`, 0 référence d'achat) ;
  M1 gate à 0 écriture, M4 re-run idempotent (0 partout, intégrité vide), 3
  redémarrages M1 sans résurrection, 16 collections byte-stables, registre cible et
  liens base (GRAM/MILLILITER, facteur 1) validés, contrôle C1 (cible acceptée,
  époque refusée).
- **Espace B** `demo-chnawa-f2-m4-legacy` (neuf, la voie réelle C2/M1) : amorçage M1
  historique (35 unités `label/kind` + 2 dimensions d'époque), puis M4 run 1 :
  35 unités + 2 dimensions convertis, 72 lignes de correspondance (35 `old_id` +
  35 `CODE_` + 2 `DIM_`), 35 noms fr, 35 tombstones unités + 2 tombstones dimensions
  (contenu verbatim), **0 divergence, 0 non résolu, intégrité vide (C2 tient)** ;
  run 2 idempotent et byte-stable ; 3 redémarrages M1 sans aucune écriture ni
  résurrection ; les 11 collections protégées byte-stables entre pré-M4 et final
  (M4 n'a touché que son périmètre d'écriture) ; contrôle C1 final.
- **Incidents sans impact** : plantage ESM bénin du script à l'étape 12 après le run 2
  réussi (reprise par un script dédié sur l'état post-run 2, aucune migration
  ré-exécutée) ; deux refus d'exécution avant campagne, traités en durcissant les
  gardes du script (plan archivé présent + préflight/backup vérifié exigés).
- **Statuts** : tests exécutés (campagne du 28/11, artefacts horodatés dans
  `.vitest/audit-m4-c2-2026-11-28/`, hors Git) ; les équivalences suspendues
  (`c.à.s / L`, facteurs des cuillères) n'ont été ni touchées ni décidées.

**Qualification du lot D** : tsc = 1 erreur DT-01 exacte ; oxlint = 1 erreur
préexistante (`entityId.test.ts`) ; voie unitaire complète exécutée en fin de lot
(résultats au rapport, aucun échec nouveau) ; aucune donnée métier modifiée, aucun
émulateur touché, aucun commit sans GO du chef.

### 11.19 Livrables B finalisé, C analysé, plan sweep catégories (28/11/2026)

**GO du chef 28/11** (après la campagne M4 PASSED) : finaliser le livrable B, produire
l'analyse fonctionnelle C, préparer le plan du contrôle catégories. Lecture seule,
aucune donnée métier modifiée, aucune équivalence appliquée, aucun commit sans autorisation.

- **B — tableau consolidé final des 118 ingrédients** :
  `preuves/b-tableau-consolide-final-2026-11-28.md` (+ version HTML filtrable du même nom).
  Hérite du classement du 27/11 (62 certains / 39 spécifiques / 16 ambigus / 1 non résolu,
  nombres identiques) et l'enrichit : **unités rencontrées dans les recettes** (scan lecture
  seule du corpus intégré `initialRecipes` — 119 recettes, 1 243 lignes, 35 formes d'unités),
  nature de chaque correspondance, facteur proposé et son origine, certitude, conséquences
  sur conversions/agrégations, décision attendue par ligne. **Constats nouveaux** : 11 formes
  d'unités de recette non résolues par le registre (qualificateurs descriptifs collés :
  « pièce (frites) », « gousse », « jaunes », « baguette », « L (friture) »… à normaliser ou
  parquer — arbitrage) ; variantes de pluriel résolues par repli ; 6 ingrédients du catalogue
  jamais utilisés dans le corpus intégré. **Limite assumée consignée** : les recettes réelles
  du chef vivent en base et ne sont pas lues ici (corpus intégré seul périmètre vérifiable en
  lecture seule). `c.à.s / L` reste non résolu ; aucun facteur universel de cuillère ; aucun
  poids ou volume inventé. Artefact brut : `.vitest/audit-b-tableau-2026-11-28/` (hors Git).
- **C — analyse fonctionnelle asymétrie impossible-vs-exact** :
  `preuves/c-asymetrie-impossible-exact-analyse-2026-11-28.md`. Matrice de 13 cas sur
  `assessAvailabilityItem` (lu @ `aa14f5a` dans `feature-conversion-engine-tests`). Bilan :
  11 cas conformes (les garanties honnêtes tiennent : jamais de faux « missing », jamais de
  confirmé sur de l'approximatif) ; **2 écarts (cas 1 et 7, même racine)** — le court-circuit
  `conversion-impossible` placé avant les tests de couverture masque une conclusion plus
  précise (confirmée/estimée) quand la somme exacte prouve déjà la couverture ; il protège
  correctement contre les faux « missing » (règle non-bornes, C2). Proposition pour arbitrage
  (aucun changement à ce stade) : déplacer le test « impossible » après les tests de couverture
  — C2 préservé, précision honnête restaurée. Clause du chef vérifiée : une contribution
  inconnue ne peut qu'ajouter du stock, elle ne peut jamais invalider une couverture exacte
  prouvée, et elle interdit correctement toute insuffisance démontrée.
- **Sweep catégories — plan de contrôle** : `preuves/sweep-categories-plan-2026-11-28.md`
  (pré-lecture : périmètre, contrôles, preuves, séquence ; en attente du GO d'exécution et du
  choix d'espace). Toute collision d'ids entre les deux arbres = divergence signalée, données
  isolées pour arbitrage, aucune traduction écrasée, aucune association arbitraire.

**Statuts** : code présent (analyse/table sur lecture) ; tests exécutés (scan B en lecture
seule, exécuté) ; **aucun commit** — périmètre de commit proposé avec le rapport, en attente
du GO du chef.

### 11.20 Arbitrages du chef du 28/11 (2e tour) : B accepté, C GOé, sweep lecture seule (28/11/2026)

**Décisions du chef** (message du 28/11, après examen des livrables § 11.19) : le tableau B
est **accepté comme livrable d'audit** (limite de périmètre assumée) ; les 62 correspondances
certaines sont conservées comme propositions de validation des unités de référence ; les 39
équivalences spécifiques restent soumises à arbitrage individuel ; les 16 ambigus et le non
résolu restent sans application ; `c.à.s / L` demeure non résolu ; aucun facteur universel de
cuillère ; aucune équivalence spécifique automatique. GO : normalisation des 11 formes (sans
effet quantitatif), correction C, sweep lecture seule, commit documentaire.

- **B — proposition de normalisation des 11 formes** :
  `preuves/b-normalisation-formes-recette-2026-11-28.md`. Classes N1/N2 (7 formes : unité du
  registre + descripteur de préparation/état/partie à détacher — g, L, pièce), N3 (2 formes :
  alias manquant — « gousse » vers `gousses`, « baguette(s rassis) » vers `pièce` sans alias
  global), **N4 (1 forme : « jaunes » = jaune d'œuf — nécessite réellement une nouvelle unité
  ou un traitement en sous-ingrédient, arbitrage)**, N5 (rappel : les comptées restent non
  convertibles). Règle verrouillée : la normalisation textuelle n'autorise **jamais** une
  conversion quantitative nouvelle. Voies d'application (lecture / données / mixte) proposées,
  rien d'appliqué.
- **C — correction appliquée (code présent, tests exécutés, non commité)** :
  le contrôle des entrées impossibles est déplacé **après** les tests de couverture dans
  `assessAvailabilityItem` (`src/core/kitchen/availability.ts`, version commitée @ `9600c71`)
  — `confirmed` dès que la somme exacte prouve la couverture, `estimated` dès que l'exact+estimé
  la couvre, `indeterminate / conversion-impossible` à défaut (C2 préservé, jamais de faux
  « missing »). Rapport mis à jour : `preuves/c-asymetrie-impossible-exact-analyse-2026-11-28.md`
  (§ 5 : comportement final). 9 tests de matrice ajoutés (`availability.test.ts`) ; voie
  unitaire complète : **1 358 passés / 7 ignorés / 1 échec préexistant**
  (`unitAliasesRemoval.test.ts` — artefact absent du worktree, chantier propriétaire). **Périmètre
  technique présenté séparément avant tout commit** (demande du chef) ; signalé : le même
  réordonnancement devra être appliqué sur la version « mode » non commitée du chantier C
  (`feature-conversion-engine-tests`) lorsqu'elle sera intégrée ; les cas 11–12 (modes
  d'emplacement) de la matrice dépendent de ce refactor non commité.
- **Sweep catégories — exécuté en lecture seule sur `demo-chnawa-f1`** :
  `preuves/sweep-categories-rapport-2026-11-28.md`. Tous les contrôles passés, **zéro écriture**,
  intersection des ids vide — **mais résultat vacuum** : l'espace de démonstration ne contient
  aucune catégorie, traduction ni ingrédient (cohérent avec les inventaires M4). L'unicité
  réelle des ids reste **ouverte** ; deux voies proposées (amorçage de données représentatives
  en émulateur, ou contrôle étendu à la base réelle sous décision explicite). Garde m7
  (`id-taken` à l'écriture) reste la garantie permanente.
- **Commit documentaire GOé** : tableau B (MD), analyse C, plan + rapport du sweep,
  `evolution.md` — HTML du tableau **exclu du commit** (support d'arbitrage conservé sur
  disque). Scripts et artefacts de génération conservés dans `.vitest/` tant qu'utiles.

### 11.21 Correction C appliquée et commitée sur `feature/conversion-engine-tests` (28/11/2026)

**GO du chef** : application de la correction de la matrice C dans le worktree du chantier C
(`feature-conversion-engine-tests`), en deux commits isolés après examen du diff complet du
refactor non commité de C (40 fichiers examinés, classés : 7 fichiers lot F2-C réel + 33
fichiers de formatage Prettier B2-bis, exclus du périmètre).

| Commit | SHA | Contenu (périmètre validé) |
|---|---|---|
| 1 — refactor | `5176021` | `feat(f2): availability location modes and honest separate sums (lot F2-C)` — 7 fichiers : modes d'emplacement (`AvailabilityLocationMode`, `stockEntriesForAvailabilityMode`, champ `location`), extraction `sumStockQuantities` (sommes exactes/estimées séparées), tests du lot (availability, quantitative, costEstimate, conversionService) + § 11.17 du dossier |
| 2 — correction | `f0fdae8` (parent `5176021`) | `fix(f2): prove exact or estimated coverage before an impossible contribution blocks the verdict (matrix C)` — 2 fichiers : réordonnancement dans `assessAvailabilityItem` (couverture exacte puis estimée vérifiées **avant** le contrôle impossible) + bloc de tests `matrix C` (9 scénarios + cas combinés 11–12) |

**Règles métier corrigées** (comportement final) : une entrée impossible est une quantité connue
en stock dont la conversion est impossible — son apport ne peut qu'ajouter ; elle n'invalide
jamais une couverture prouvée (exacte → `confirmed`, exact+estimée → `estimated`) et conserve
son blocage de toute insuffisance démontrée (`indeterminate / conversion-impossible`, C2
préservé, jamais de faux « missing »). Garanties inchangées : sommes séparées (`exactSum` seule
prouve), modes d'emplacement, exhaustion, porte CT-A1, agrégation au pire item honnête.

**Tests et contrôles (worktree C)** : baseline refactor-seul 97 verts ; état final 1 370 passés
/ 7 ignorés / **1 échec préexistant** `unitAliasesRemoval.test.ts` (artefact absent du worktree,
chantier propriétaire, non touché) ; `tsc` = 1 erreur DT-01 exacte (`lotF1LegacyFixture.test.ts`
TS2345), aucune nouvelle ; 48/48 sur les tests ciblés. **Les 33 modifications Prettier B2-bis
restent non commitées** (chantier distinct, autorisation propre) ; sauvegardes `.vitest/fix-preserved/`
conservées (redondantes avec l'historique Git). Worktree D : le portage local préalable de la
correction (`docs/f2-coherence-audit`, non commité) est **supersédé** par la version validée de C —
à arbitrer (reprise ou abandon local) ; aucun push, PR, merge.

**Audit catégories repris (lecture seule, `demo-chnawa-f1`, 28/11, 2e exécution)** : tous
contrôles passés, zéro écriture, intersection vide — **résultat vacuum confirmé** (l'espace ne
contient aucune catégorie, traduction ni ingrédient) ; l'unicité réelle reste ouverte, deux voies
proposées (amorçage de données représentatives en émulateur, ou contrôle en base réelle sous
décision explicite). Rapport : `preuves/sweep-categories-rapport-2026-11-28.md` (§ 2 inchangé).

### 11.22 Option A exécutée — garde m7 validée sur jeu représentatif isolé (28/11/2026, soir)

**GO du chef** : option A — préparer un jeu de données représentatif dans un espace émulateur
**isolé** (`demo-chnawa-f2-categories-sweep`), y relancer le sweep lecture seule et y tester la
garde m7 avec un scénario de collision contrôlé. Espaces de référence jamais ciblés (gardes de
projet à chaque script, refus explicite de l'amorçage sur `demo-chnawa-f1`) ; données réelles
jamais touchées. Rapport : `preuves/sweep-categories-optiona-rapport-2026-11-28.md` (commité
@ `4df2ac4` avec le plan).

- **Amorçage représentatif** : 9 catégories intégrées stockées verbatim + 5 catégories recettes
  de test (assumées : aucun arbre recettes dans le code) + 56 lignes `TRA_` (4 langues) +
  3 références d'ingrédients ; journalisé + backup. **Anomalie d'amorçage documentée et réparée**
  (bug du script d'amorçage : clés localisées au lieu de `name_*` → 20 lignes `TRA_` sans nom,
  **détectées par le sweep** qui s'est arrêté ; la séquence des révisions prouve un écrivain
  unique ; documents réécrits en entier, backup re-capturé).
- **Sweep sur l'état conforme** : vert (intersection vide, traductions complètes, références
  résolues, zéro écriture) — conforme **non vacuum** cette fois.
- **5a — garde m7 en pur core (zéro écriture, zéro émulateur)** : `validateCategory` refuse
  `id-taken` dans les **deux directions** (id de l'arbre ingrédients soumis à l'arbre recettes
  et inversement) ; un id neuf est accepté.
- **5b — collision réelle contrôlée** : `desserts` écrit dans l'arbre ingrédients (il vit déjà
  dans l'arbre recettes) + 1 référence d'ingrédient ; noms collatéraux **journalisés, jamais
  écrits** (les ids `TRA_` sont globaux par entité — aucune traduction écrasée) ; le sweep
  **détecte** la collision, isole la divergence (`collisions.json`, les deux côtés complets),
  **s'arrête sans aucune correction automatique ni réécriture** (vérifié par re-lecture).
  Point de contrôle du chef honoré : purge suspendue jusqu'à GO explicite.
- **5c — restauration contrôlée (GO du chef)** : preuves 5b préservées (originaux intacts +
  copies `5c-preserved-*` + snapshot de l'état conflictuel) ; restauration document par document
  depuis `backup-no-collision.json` — exactement 2 retraits par tombstone (la catégorie injectée
  et l'ingrédient de test), chaque document survivant comparé au backup, traductions globales
  jamais supprimées ni recréées ; vérification finale d'identité document par document ;
  **sweep de contrôle vert, zéro écriture**. Le détecteur distingue l'état conforme (vert) de
  l'état conflictuel (arrêt signalé) — prouvé par les preuves des deux exécutions.
- **Contrôles de sécurité** : espaces M4 de référence réinventoriés lecture seule (état 27/11
  exact sur `demo-chnawa-f1`, état post-M4 exact sur `demo-chnawa-f2-m4-legacy`) ; toutes les
  écritures confinées à l'espace isolé ; 23 artefacts hors Git.

**Portée de la démonstration — ce qui est démontré et ce qui reste ouvert** :

- **Démontré** : la garde m7 rejette un id déjà pris dans l'autre arbre, dans les deux
  directions, à l'écriture ; le sweep lecture seule détecte une collision réelle, l'isole en
  divergence (catégories, traductions, références), s'arrête et ne corrige jamais
  automatiquement ; la restauration contrôlée ramène l'espace à l'état conforme.
- **Non démontré et à ne pas déduire** : **l'absence de collisions dans les données
  historiques réelles** (arbres du chef en base) — le jeu représentatif est dérivé du seed
  intégré et ne comprend ni les données réelles ni leur historique d'édition. La vérification
  des données réelles reste **à mener** : soit par amorçage d'une copie représentative des
  arbres réels (sous décision d'accès), soit par un contrôle étendu à la base réelle
  (décision explicite du chef, lecture seule garantie). La garde m7 demeure la garantie
  permanente à l'écriture, quel que soit l'état des données existantes.

### 11.23 Répétition T1/T2 sur émulateur — procédures validées, défaut d'intégration trouvé et corrigé (28/11/2026, soir)

**Objectif** : valider les procédures T1 (références d'ingrédient) et T2 (équivalences
`ingredient_units`) par une répétition complète sur un espace émulateur **isolé et jetable**
(`demo-chnawa-f2-conversions-rehearsal`), **sans aucune application en base réelle** (GO du
chef : répétition autorisée, application suspendue aux arbitrages métier et autorisations
d'écriture distinctes).

**Dispositif** : script `.vitest/audit-t1t2-rehearsal-2026-11-28/t1t2-rehearsal.ts` — espace
piné obligatoirement à la valeur répétition (garde en tête de script : hôte local uniquement,
espace différent des trois espaces de référence), inventaire des espaces de référence relu en
lecture seule en fin de course, valeurs d'équivalence étiquetées « REHEARSAL TEST VALUE »
(jeu de test, jamais une décision métier), données d'amorçage limitées au registre validé
(35 unités + 2 dimensions, seed puis M4) et à 4 ingrédients de test (poulet, œuf, lait,
farine).

**Résultats** (rapport daté : `preuves/t1t2-repetition-2026-11-28.md` ; sorties brutes :
`t1-report.json`, `t2-report.json`, `engine-verdicts.json`, `rehearsal-OK.json`) :

- **T1** : 4 références `conversion_reference_unit_id` écrites (put entier, doc relue et
  validée par `parseStoredIngredient`).
- **T2** : 1 équivalence `ingredient_units` (`iu_ing_oeuf_piece`, 1 pièce ≈ 60 g, estimated,
  étiquetée) écrite, relue et validée par `parseStoredIngredientUnit`.
- **Moteur, verdicts réels** (`assessAvailabilityItem` via le contexte construit par
  `buildConversionContexts`) : lait 1 L besoin / 1,5 L stock → `confirmed/exact-sufficient` ;
  œuf 2 pièces besoin / 180 g stock → `estimated/estimated-sufficient` ; farine 1 kg besoin /
  500 g stock → `insufficient-demonstrated/exact-insufficient` — les trois statuts attendus,
  jamais de fausse précision.

**Deux constats de procédure consignés** (matière pour D2 et pour les procédures réelles) :

1. **Référence comptée = comparaison identique exacte** : quand la référence d'un ingrédient
   est l'unité comptée elle-même (œuf → pièce), une équivalence pièce→pièce est une identité ;
   le moteur l'écarte à raison. Le **schéma D2 réel** pour une unité d'achat comptée est :
   référence de masse (g) + équivalence pièce→g estimée. Les tableaux D2 à remplir doivent
   exprimer chaque valeur dans **l'unité de référence** de l'ingrédient.
2. **Le contexte du moteur doit être construit par `buildConversionContexts`** : la forme
   stockée (`parseStoredIngredientUnit`) met l'unité au niveau de la **ligne** (`doc.unit_id`)
   ; un contexte assemblé à la main avec l'équivalence brute perd silencieusement la
   correspondance.

**Défaut d'intégration trouvé et corrigé** (c'est exactement le rôle de la répétition) :
`ingredientConversionContextOf`/`asEquivalence` lisait l'unité de l'équivalence **dans
l'objet équivalence** (`equivalence.unitId ?? equivalence.unit_id`) — or les lignes stockées
réelles n'ont jamais cette clé (l'unité est au niveau de la ligne) : **toute équivalence réelle
était silencieusement perdue**, chaque conversion spécifique serait passée en
`impossible/no-equivalence` et toute disponibilité en `indeterminate`. Le défaut était
**latent** (aucun appelant de production ne fournit encore `unitDocs`) et **non couvert par les
tests** (les lignes de test embarquaient `unit_id` dans l'objet équivalence, forme que le
stockage réel ne produit jamais). Correction minimale : l'unité de la ligne est passée en
repli à `asEquivalence` + un test de la forme stockée réelle. **Portée** : appliquée dans les
deux arbres de travail (D : `src/core/matching/quantitative.ts` + `.test.ts`, non commité ;
C : mêmes deux fichiers, non commité) — commit sous périmètre et GO distincts ; réconciliation
prévue à l'intégration des branches.

**Contrôles après correction** : D — unitaire 1359 passés / 1 échec préexistant
(`unitAliasesRemoval`, artefact absent) / 7 sautés, émulateur 54/54, tsc 1 erreur (DT-01
gelée) ; C — unitaire 1371 passés / même échec préexistant / 7 sautés, émulateur 54/54, tsc 1
erreur (DT-01). Anomalie sans impact consignée : un lancement **mono-fichier** de
`firestoreStore.test.ts` a échoué une fois (`Transaction is invalid or closed`), non
reproductible ensuite ni dans D ni dans C (raté intermittent de l'émulateur, aucune relation
avec la correction du core) ; les suites complètes restent 54/54 sur les deux arbres.

**Limites** : la répétition ne remplace pas l'application réelle (T1/T2 attendent les GO) ;
l'espace répétition reste jetable (état cohérent pour relance : registre + 4 ingrédients + 1
équivalence étiquetée).
### 11.24 Arbitrages métier D1–D4 validés, D5 appliqué, backoffice des équivalences livré (28/11/2026, soir)

**Décisions validées (chef, exécution sans nouveau GO)** : D1 — les 62 références validées
(application en base au lot d'application, procédure prouvée par la répétition T1/T2) ;
D2 lot 1 — œuf 50 g/pièce, citron 58 g/pièce (chair), thon 165 g/boîte égouttée, tomate
concentrée **17 g/c.à.s** (l'unité retenue est la cuillère, pas la boîte), yaourt 110 g/pot,
miel **21 g/c.à.s** (le pot reste sans équivalence) — toutes `estimated` ; D3 — c.à.s = 15 ml,
c.à.c = 5 ml (facteurs de volume standard, exacts, initialisation du registre modifiable au
backoffice), conversions massiques **par ingrédient** : farine 7,5 g/c.à.s et 2,5 g/c.à.c,
sucre blanc 12,5 et 4,2, cacao 5,4 et 1,8, miel 21 g/c.à.s — **aucune conversion massique
universelle des cuillères** ; D4 — référence de l'huile d'olive = **L** (conversions
L/ml/cuillères uniquement, jamais de grammes automatiques) ; D5 — traitée selon les
recommandations du dossier (N1/N2 règle de lecture, N3 alias `gousse` + rattachement
`baguette`→`pièce` par ingrédient, N4 unité comptée `jaune` sans facteur).

**Code livré (arbre C, non commité sauf mention contraire)** : registre — facteurs standard
des cuillères 15/5 (D3), unité `jaune` et variantes écrites (`gousse`→`gousses`,
`pièces`→`pièce`, `jaunes`→`jaune`) (D5) ; résolution — `stripUnitQualifier` (qualificatif
entre parenthèses en FIN de forme = descripteur, jamais une unité ; les libellés composés
réels type « boîte (400 ml) » restent résolus verbatim d'abord) + `written_unit_aliases`
par ingrédient (D5 N3 : rattachement par ingrédient, jamais global) + `active?: boolean`
sur `ingredient_units` (désactivation explicite, ligne gardée, moteur inerte) ; moteur —
`engineStockView` (projection F1 → entrées + épuisés) et `unitAliases` porté par le contexte ;
**backoffice** — page `/admin › Moteur › Équivalences` (référence par ingrédient, lignes
d'équivalence : ajout, modification, activation/désactivation, suppression ; textes en 4
langues ; écritures persistées via le mécanisme de sync, effet immédiat sur le moteur) ;
**interface** — couche quantitative branchée sur les suggestions et la fiche recette
(stock + `unitDocs` + lookup du registre, relecture en direct).

**Contrôles (28/11, 23:52)** : C unitaire 1378 passés / 7 sautés / 1 échec préexistant
(`unitAliasesRemoval`) ; émulateur 54/54 (raté intermittent d'état déjà documenté) ; tsc 1
erreur (DT-01 gelée) ; oxlint 0 sur le périmètre modifié.

**Reste à arbitrer (propositions sourcées présentées au chef)** : D2 lots 2–3 (33 lignes) et
D3 (15 ingrédients cuillères restants : 5 c.à.s — câpres, harissa, menthe séchée, pesto, rob —
et 10 c.à.c — cannelle, cumin, curcuma, curry, graines de coriandre, moutarde, origan,
paprika, piment moulu, tabel & karwiya). L'application des valeurs en base reste soumise à
l'autorisation d'écriture distincte (règle permanente), au plus tôt quand ces arbitrages sont
rendus.
### 11.25 Convention des identifiants d'unité : bascule vers les ids techniques `UNT_…` (28/11, nuit)

**Décision du chef (29/11)** : les ids du seed ne sont pas une convention durable pour
`ingredient_units.unit_id`, `conversion_reference_unit_id` et les alias D5 — l'architecture
cible porte les **ids techniques du registre central** (`UNT_…`). La répétition antérieure
prouvait la mécanique, pas la conformité de la convention.

**Cause racine (analysée)** : `UnitRegistryStore.registryLookup()` fusionnait les records
du seed et les vues cibles, mais ne construisait ses **alias** qu'à partir du seed — toute
forme écrite (« pièce », « c.à.s »…) se résolvait donc vers l'ids seed, et les équivalences,
clées sur ces ids, ne pouvaient pas porter des `UNT_…`.

**Correction livrée (arbre C, non commité)** : `composeRuntimeLookup` (core, source unique
utilisée par le store et les scripts) — **cible d'abord** : chaque forme écrite (id technique,
CODE fonctionnel, symbole, nom localisé dans les 4 langues) se résout vers le record `UNT_…` ;
le jumeau seed d'une unité couverte par la cible **disparaît totalement** (`byId` seed = null,
aucun repli silencieux) ; le seed ne sert que les unités (et jetons) que la cible ne porte pas
(démarrage à froid, unité retirée par l'admin). Données de la vague réécrites en **codes
fonctionnels** (identité stable de `UNIT_CORRESPONDENCE`) — le script d'application résout
code → `UNT_…` **depuis le registre propre à chaque espace** (jamais de mapping stocké).
Page backoffice : affichage par les noms du registre (`unitName`), plus les libellés seed.

**Preuves (artefacts `.vitest/audit-vague1-2026-11-28/`)** : `vague1-unt-rehearsal.ts` —
l'espace répétition jetable réécrit en ids `UNT_…` (112 références + alias baguette + 55
lignes, anciennes lignes seed supprimées dans cet espace jetable) ; **0 fuite seed**
(`unit_id`/références tous `UNT_…`, `byId(seed)` = null) ; **les 10 contrôles moteurs rejoués
verts** (baguette `estimated` conformément à la correction, 4 conditionnements exacts, huile
D4, harissa suspendue sans contexte). Préflight adapté au nouvel espace dédié
`demo-chnawa-f2-wave1` (paramétrable, contrôles UNT ajoutés) — rejoué vert en lecture seule
sur l'espace répétition : 55 lignes déjà en `UNT_…`, 0 conflit, cohérence 4 exact / 51
estimated, backup par espace sur disque.

**Contrôles** : C unitaire **1380 passés** (+2 tests de résolution) / 1 échec préexistant
(`unitAliasesRemoval`) / 7 sautés ; émulateur 54/54 ; tsc 1 erreur (DT-01 gelée). Le commit
du lot convention `UNT_…` (targetModel, UnitRegistryStore + tests, EquivalencesPage) attend
le GO du chef — rien n'est commité, aucune écriture hors espace jetable.
### 11.26 Arbitrage pesto (29/11) — ancrage de l'équivalence D3, préflight wave1 GO

**Décision du chef (option b)** : `ing_pesto` — classé ambigu dans l'audit 118, porteur
d'une ligne d'équivalence sans ancre — reçoit la référence `g` ; l'équivalence
`TABLESPOON = 16 g (estimated, note « pâte ≈ 1,05 g/ml — acceptée ») est conservée.
Complément d'ancrage d'une équivalence D3 déjà validée : aucune nouvelle valeur métier.

**Effet sur le plan vague 1** : 113 ingrédients (bootstrap + références : 62 D1 + 51
D2/D3/D4), 55 lignes (toutes ancrées), 2 facteurs registre D3, 0 suppression. Données
mises à jour (`vague1-data.json` : `ing_pesto` dans le groupe D2/D3 g).

**Ancrage vérifié** (lecture seule, registre m4-legacy comme stand-in sémantique) :
doc parse ✓, ligne `validateIngredientUnit` ✓, moteur : 2 c.à.s vs 100 g →
estimated/estimated-sufficient ; vs 30 g → indeterminate/estimated-insufficient
(verdict conçu — une estimation ne démontre jamais une insuffisance) ; vs 32 g →
estimated/estimated-sufficient.

**Préflight wave1 rejoué vert** (`preuves/wave1-preflight-espace-dedie-2026-11-29.md`,
§ 7) : D1 62/62, 0 doublon, 0 fuite seed, isolation byte-stable des 4 espaces,
wave1 toujours à 0 collection. **Verdict GO** — l'initialisation (rejeu M1+M4) et
l'application restent subordonnées à l'autorisation d'écriture distincte du chef.
### 11.27 Wave 1 appliquée sur `demo-chnawa-f2-wave1` (29/11, GO du chef)

**Exécution de bout en bout** (rapport : `preuves/wave1-application-2026-11-29.md`) :
registre initialisé par rejeu M1+M4 (**36 unités héritées dont `jaune`** — l'écart vs la
baseline 35 a été signalé puis arbitré par le chef, option A « conserver le seed actuel » ;
M4 : 35 converties ; registre **186 docs**), puis périmètre réconcilié : **113 documents
`ingredients`** (1 put entier chacun, référence + alias baguette inclus), **55 lignes
`ingredient_units`** (exact 4 / estimated 51), **2 facteurs registre** (TABLESPOON 15,
TEASPOON 5), **0 suppression**.

**Différentiel B3 exact : 170 documents** (168 créés + 2 mis à jour, `_sync_meta`
inchangé) ; **état final 354 docs** ; intégrité verte (tout `unit_id`/référence en
`UNT_…`, 0 fuite seed, 0 doublon, FK résolues, 35 traductions cohérentes) ; **11/11
verdicts moteur** (les 10 scénarios validés + le verdict pesto issu de l'arbitrage
option b — contrôle d'ancrage, sans élargissement du périmètre) ; **idempotence prouvée**
(170 re-puts → état byte-identique) ; **isolation prouvée** (empreintes byte-stables des
4 espaces existants, B1 = m4-legacy intact).

**Deux défauts du script de vérification** (détectés par ses gardes, documentés) : filtre
d'unités actives laissant passer les records nuls des tombstones ; records de registre lus
avant l'écriture des facteurs cuillères. Corrigés dans le script, sans toucher aux données
métier (puts entiers → reconvergence de la reprise).

`demo-chnawa-f2-wave1` porte désormais le registre cible en ids techniques `UNT_…` et les
données de conversion complètes. Restent sous GO distincts : commit documentaire, T7
(campagne finale), T8 (intégration).

### 11.28 Campagne finale T7 exécutée et clôturée (29/11/2026, GO du chef)

T7 a été exécutée sur l'état de code C `f9c6a96` sous GO explicite, après revue préalable
du garde et du script de rejeu. **Bilan : 5 contrôles conformes sur 7 ; 2 contrôles
qualité en échec (Oxlint et Prettier)** — jamais présentés comme résolus ni masqués :

- ✅ unitaire **1 380 passés / 7 sautés / 1 échec gelé** (`unitAliasesRemoval`, anomalie
  historique distincte) ; émulateur **54/54** exclusivement sur le project ID jetable
  `t7-emulator-suite` (garde de process `t7-guard.cjs` validée 8/8, modes
  `emulator-suite`/`readonly-verdicts`, quatre espaces strictement protégés jamais
  ciblés, variables de routage alternatif refusées) ;
- ✅ rejeu des **11 verdicts moteur strictement en lecture seule** sur `demo-chnawa-f2-wave1`,
  identiques à `wave1-OK.json` (volumes exacts 71/4/35/113/55) ; `tsc` = **DT-01 seule**
  (anomalie gelée) ; les **5 espaces restés byte-stables** avant/après la campagne ;
- ❌ **DT-02** (Oxlint : 2 erreurs sur code committé — introductions démontrées
  `f9c6a96` et `4c5fa97`) et **DT-03** (Prettier : 24 fichiers committés non conformes,
  dette de formatage préexistante, non imputable à `f9c6a96`) — consignées dans la
  roadmap et **reportées à une campagne dédiée de résorption de la dette technique**,
  après la finalisation fonctionnelle de F2 ; aucune correction engagée.

Le moteur de conversion, la disponibilité quantitative, la persistance du registre et
l'isolation des espaces sont validés. T7 est techniquement clôturée. Rapport complet :
`preuves/t7-campagne-2026-11-29.md` ; artefacts : `.vitest/audit-t7-2026-11-29/`
(arbre C, ignorés par Git). Restent sous GO distincts : T8 (intégration), résorption de
la dette technique (DT-01/DT-02/DT-03).

### 11.29 Clôture fonctionnelle F2 (29/11/2026, GO du chef)

**Statut retenu** : « F2 — périmètre fonctionnel implémenté et validé sur l'environnement
de stabilisation ; points complémentaires et intégration T8 suivis séparément. » — F2
n'est ni globalement intégrée ni livrée.

- **Implémenté et validé** : registre cible des unités (lecture stricte cible d'abord,
  ids `UNT_…` par espace, aucun repli seed) ; moteur de conversion et disponibilité
  quantitative (quatre conclusions, couverture prouvée avant contribution impossible) ;
  backoffice des équivalences ; décisions D1–D5 + pesto vérifiées **appliquées** en
  données et en code (contrôles T7 lecture seule) ; vague 1 sur l'espace de
  stabilisation `demo-chnawa-f2-wave1` (354 docs, idempotence, intégrité, 11/11
  verdicts) ; T7 bilan **5 contrôles conformes sur 7** ; 5 espaces byte-stables.
- **Non conformes — jamais masqués** : Oxlint (DT-02) et Prettier (DT-03) en échec sur
  l'arbre committé ; DT-01 (1 erreur TS restante, 8 historiques conservés) et l'échec
  historique `unitAliasesRemoval` maintenus distincts — **DT-01/DT-02/DT-03 reportées à
  une campagne dédiée de résorption de la dette technique** (aucune correction engagée).
- **Vérifications complémentaires encore nécessaires** : collisions de catégories sur
  les **arbres réels** du chef (limite assumée du sweep représentatif) ; forme d'achat
  « c.à.s / L » (id `null`, détermination manuelle attendue).
- **Livraison éventuelle sur d'autres espaces** : sous décision explicite, jamais
  réclamée ; la vague n'existe que sur l'espace de stabilisation.
- **T8 (intégration des branches B/C/D dans `develop`)** : sous autorisation distincte.

Bilan complet : `preuves/f2-cloture-fonctionnelle-2026-11-29.md`.

### 11.30 Lot F2-C — audit du moteur de conversions/disponibilité et tests transversaux (27/11/2026)
 Section initialement numérotée § 11.17 sur la voie C (lot F2-C, commit f9c6a96) ; renumérotée à l'intégration pour la collision de numérotation avec le § 11.17 de la voie D (nettoyage des régions).

**Mandat** (branche de travail `feature/conversion-engine-tests` créée depuis
`feature/f2-conversions-availability` @ `aa14f5a`) : audit de l'implémentation du moteur contre
les contrats F2 (§ 11.1–11.16), complétion des fonctionnalités indépendantes des références
métier, tests transversaux. Aucune donnée touchée (aucun espace d'émulateur), aucune référence
de conversion nouvelle, cuillères = volume sans facteur établi, « c.à.s / L » non résolu.

**Audit (lecture directe de l'arbre) — conforme aux contrats** :

- `verdicts.ts` (F2-L1) : exact / `approximate` **réservé** / impossible typé, mécanique unique
  (`relateUnits`/`convertQuantities`), garde `invalid-quantity`, balayage exhaustif testé.
- `conversionTable.ts` : mémoïsation par paire, quantité hors cache (jamais empoisonnée), clés
  stables sans collision.
- `conversionContext.ts` (CT-A1) : parse exigeant, équivalences sans référence refusées,
  `quantitativeAnalysisAllowed` = décision de mode unique.
- `registry.ts` (CT-A2) : intégrité C3/C4, règle d'identité, cuillères volume-sans-facteur,
  « c.à.s / L » jamais une unité.
- `conversionService.ts` (CT-A3) : priorité identité → standard → texte → spécifique →
  impossible ; propagation de l'estimation ; `no-equivalence` ; deux espaces de noms de cache.
- `availability.ts` (F2-L2-d) : quatre conclusions jamais fusionnées, règle non-bornes,
  `confirmed_sum`/`estimated_sum` conformes au cadre § 11.16.7 (l'insuffisance n'est démontrée
  que par un total exact sous le besoin, sans inconnue ni estimation).
- `quantitative.ts` (F2-L3) : pont sans changement de décision (tiers = présence seule, F3).
- Registre cible (`targetModel.ts`, `unitCorrespondence.ts`, `targetMigration.ts`) : forme
  `TargetUnit`/`TargetDimension` conforme au cadre § 11.15/11.16 (pas de COUNT, symboles
  véritables seuls, `LITER`, noms via l'i18n global — jamais de champs embarqués, jamais
  d'alias persisté, jetons dérivés au runtime, aucune invention de facteur).
- Estimations de coût : `recipeCostRange`/`PriceRange`/`suggestRecipeCost` registry-aware,
  repli sur l'estimation du chef, garde anti-données incohérentes — déjà testés.

**Complétion (code présent, tests exécutés, non commité)** :

- **Modes de disponibilité (frigo/placard)** : `AvailabilityLocationMode` (`all`/`fridge`/`pantry`),
  `stockEntriesForAvailabilityMode` (règle pure : une localisation précise garde ses entrées ET
  les entrées de localisation inconnue — elles ne peuvent qu'aider, jamais démontrer une absence,
  invariant C2 prioritaire sur une disponibilité légèrement surestimée) ; le filtre de mode
  précède la confirmation « présence seule » (une présence au placard ne confirme pas un besoin
  visé frigo) ; `assessAvailabilityItem`/`assessAvailability`/`indexStockEntries`/
  `assessRecipeAvailability` acceptent le mode (défaut `all`, comportement antérieur inchangé).
- **Somme de quantités compatibles** : `sumStockQuantities` (extraction de la boucle d'agrégation
  — même règle, une seule maison) : unités compatibles additionnées après conversion (0,5 kg +
  200 g = 700 g), contributions exactes/estimées/inconnues/impossibles suivies séparément,
  deux choses comptées différentes jamais additionnées.

**Tests** (projet `unit` uniquement, aucune suite émulateur) : `availability.test.ts` +15
(mode pur, sommes compatibles, modes via l'agrégation, conversions inverses),
`quantitative.test.ts` +2 (index et agrégation sensibles au mode), `conversionService.test.ts`
+1 (standard dans les deux sens g→kg/kg→g, ml→L/L→ml), `costEstimate.test.ts` +2 (unités
d'achat inverses ; refus propre des cuillères dans les deux sens). Voie unitaire complète :
**1 360 passés / 7 skips / 1 échec environnemental préexistant** (`unitAliasesRemoval.test.ts`
attend un artefact `.vitest/` non versionné, absent de ce worktree — anomalie signalée, hors
périmètre). Avant lot : 1 340/7 sur la même base — aucune régression, +20 tests. tsc = **1
erreur DT-01** (`lotF1LegacyFixture.test.ts`, gelée — les 8 erreurs documentées au 26/11 ont
été réduites par les commits des autres chantiers ; aucune nouvelle). oxlint : mes fichiers
propres (1 erreur préexistante dans `entityId.test.ts`, hors périmètre). Prettier propre sur le
périmètre. Garde d'architecture 15/15.

**Points ouverts signalés (à arbitrer, rien changé)** :

1. Dans `assessAvailabilityItem`, une conversion impossible d'une entrée **masque** une
   couverture exacte déjà suffisante (indéterminé l'emporte) — asymétrique avec l'entrée en
   présence seule, qui ne masque pas. Choix d'implémentation validé au § 11.8, la règle
   d'ordre n'est écrite nulle part : à arbitrer avant F3.
2. Dans la branche `confirmed`, `estimatedSum` est rapporté à 0 alors que des contributions
   estimées peuvent exister (superflues puisque l'exact suffit) — cosmétique, conformé au
   « confirmed_sum = contributions exactes seulement ».
3. `unitAliasesRemoval.test.ts` dépend d'un artefact non versionné (`.vitest/`) : fragile pour
   tout nouveau worktree — à corriger par le chantier propriétaire (donnée de test à versionner
   ou fixture intégrée).
4. Suites émulateur non relancées ici (mandat : aucun espace d'émulateur) — le protocole de
   réchauffement documenté reste la référence.

**Collatéral à restaurer avant commit** : un `npm run format` global a reformaté des fichiers
hors périmètre (dette Prettier préexistante) ; restauration prévue par `git checkout --` sur la
liste exacte fournie au chef (aucun contenu modifié hors formatage).
