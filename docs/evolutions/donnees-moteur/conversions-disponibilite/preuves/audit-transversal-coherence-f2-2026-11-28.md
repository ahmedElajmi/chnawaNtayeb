# Audit transversal de cohérence F2 — chantier D (`docs/f2-coherence-audit`) — 2026-11-28

> **Objet** : audit transversal de cohérence du chantier F2 (conversions & disponibilité) — lecture
> seule, aucune correction appliquée, aucune donnée métier modifiée, aucun espace d'émulateur touché.
> **Branche** : `docs/f2-coherence-audit` — **divergence signalée** : l'état de départ attendu était
> `aa14f5a` ; l'état réel est `79edb34` (« docs: record F2 chantier A closure in evolution and
> roadmap »), soit **2 commits documentaires au-delà** (`478822a` purge physique régions, `79edb34`
> clôture chantier A). `aa14f5a` est vérifié ascendant de `HEAD` ; arbre de travail propre au départ ;
> l'audit est mené sur `79edb34`. Aucun commit, aucun push, aucune PR.
> **Méthode** : lecture directe du code et des documents, exécution de suites (voie `unit`
> uniquement — **aucune suite émulateur relancée, aucune écriture hors émulateur**), reproductions
> sur adaptateur mémoire (`createMemoryDataStore` — aucune donnée métier, aucun émulateur),
> scripts temporaires confinés dans `.vitest/audit-f2-coherence-2026-11-28/` (ignoré par Git).

---

## 1. Synthèse

| # | Gravité | Constat | Fichier(s) principaux |
|---|---------|---------|------------------------|
| C1 | **Critique** | La voie d'écriture serveur refuse les documents **cibles** du registre (`units`, `unit_dimensions`) — l'éditeur d'unités du backoffice échoue côté serveur | `server/storage/collections.ts` |
| C2 | **Critique** (espaces porteurs d'un registre d'époque) | M4 : la chaîne d'unité de base des dimensions est **écrasée par `undefined`** quand toutes les lignes de correspondance sont consommées par des documents d'époque → dimensions sans `base_unit_id`, 4 problèmes d'intégrité | `server/migrations/unitRegistryMigration.ts` |
| M1 | **Majeur** | M1 (amorçage au **démarrage serveur**) ignore l'état M4 : il **ressuscite** à chaque redémarrage les documents d'époque supprimés par M4 (marqueurs `deleted` perdus) — 35 résurrections reproduites | `server/storage/unitRegistrySeed.ts` |
| M2 | **Majeur** | La validation cuisine serveur (`/api/kitchen`) lit encore la forme d'époque : après la bascule stricte, les unités du registre cible (codes, symboles, noms i18n) ne sont plus reconnues → refus `unknown-unit` possibles | `server/routes/kitchenRoutes.ts` |
| M3 | Moyen | `useCategoryNames` ne consulte **jamais** l'engin i18n global (lecture champs embarqués seule) — incohérent avec la règle transitoire « global d'abord » ; régression garantie à la suppression des champs embarqués | `src/shared/i18n/useCategoryNames.ts` |
| m4 | Mineur | Format d'id physique `TRA_<entityId>-<lang>` reconstruit **à la main** en 2 endroits au lieu de `translationDocId` (core) | `CatalogAdmin.ts`, `unitRegistryMigration.ts` |
| m5 | Mineur | Mécanisme d'étiquettes historique résiduel : `unitDescriptionIndex` sans consommateur ; double mécanisme d'affichage (`unitDisplayLabel` graine seule vs `unitName` i18n) ; l'éditeur d'ingrédient affiche l'id brut `UNT_…` | `info.ts`, `IngredientEditorModal.tsx` |
| m6 | Mineur | M4 ne retire jamais les documents de **dimension** d'époque (`mass`/`volume` avec libellés) — résidu permanent d'époque dans la collection après migration | `unitRegistryMigration.ts` |
| m7 | Mineur | Unicité des ids de catégorie **non garantie entre les deux arbres** alors que `category_translations` partage une table clé (entity_id, langue) → collision de ligne physique possible (signalée en divergence, jamais écrasée) | `categories/validation.ts`, `translationSweep.ts` |
| m8 | Mineur | `I18nStore.rowsOf/textsOf` : filtrage O(total lignes) par appel, sans index par `entity_id` — coût au tri des longues listes (`compareNames`) | `I18nStore.ts` |
| m9 | Mineur | `i18n.start()` invoqué **deux fois** (App + `UnitRegistryStore.start`) → double abonnement `refresh` (inoffensif mais inutile) | `App.tsx`, `UnitRegistryStore.ts` |
| m10 | Mineur | Portabilité SQL de la migration de suppression d'alias : `unit_aliases` absente du registre des collections → `ensureSchema` ne crée pas sa table → `removeUnitAliases` échouerait sur un SQL vierge | `unitAliasesRemoval.ts`, `sqlStore.ts` |
| m11 | Mineur | Piège d'ordre sweep ↔ M4 : après M4, le sweep des unités n'extrait plus rien (documents cibles sans `label`) — la vérification « sans perte » des noms d'unités devient muette, sans alerte | `translationSweep.ts` |
| D1 | Doc | `backoffice.md` § Unités décrit l'**éditeur d'époque** (libellé slugifié, kind 4 boutons, `validateUnitInfo`) ≠ éditeur cible réel | `docs/solution/backoffice.md` |
| D2 | Doc | `produit.md` § Langues et `interface.md` § Langues sans mention du lot i18n-dynamique ni du statut transitoire | `docs/solution/produit.md`, `docs/solution/interface.md` |
| D3 | Doc | `roadmap.md` (ligne 19) : « DT-01 (8 erreurs TS) » alors que l'état réel du worktree = **1 erreur** (réduite par les commits) | `docs/roadmap.md` |
| D4 | Doc | `firestore.rules` : commentaire stale sur `units` (« the id is the slugified unit label ») | `firestore.rules` |
| D5 | Doc (traçabilité) | La **bascule stricte du 27/11** (décision du chef) n'est consignée que dans des commentaires de code — aucune section `evolution.md` | `evolution.md` (§ 11) |
| R1 | Résidu historique (hors F2) | Textes d'erreur français en dur dans le core (`validateRecipe`/`validateIngredient`…) — convention préexistante, l'interface traduit par code de champ ; à absorber lors d'un lot textes dédié | `src/core/catalog/validation.ts` |

---

## 2. Constats détaillés

### C1 — Critique : la voie d'écriture serveur refuse la forme cible du registre

**Fichiers** : `server/storage/collections.ts` (lignes 129–148), `server/routes/dataRoutes.ts`
(`spec.parse` sur PUT/POST), `src/application/catalog/CatalogAdmin.ts` (`saveUnit`),
`src/features/backoffice/ingredients/UnitsSection.tsx`.

**Preuve (lecture + reproduction exécutée)** :

- Le client (bascule stricte 27/11, décision du chef) lit et **écrit** la forme cible :
  `container.ts` crée `SyncedCollectionStore<TargetUnit>` (`read: parseStoredTargetUnits`) et
  `CatalogAdmin.saveUnit` envoie le document cible par `PUT /api/data/units/:id` ;
- Le serveur relit **toute** écriture par `spec.parse` ; pour `units` il utilise encore
  `parseStoredUnitInfo` (forme d'époque : `label` obligatoire, `kind`, `description_fr`,
  `dimension: 'mass'|'volume'`, `factor_to_base`, `active`) et pour `unit_dimensions`
  `parseStoredUnitDimension` (id ∈ {`mass`,`volume`}, `label_fr` obligatoire) ;
- Reproduction (adaptateur mémoire, script temporaire — journal au § 4) :

```
units parse: null              <- document cible { id: UNT_…, code, symbol, dimension_id, base_factor, is_active }
unit_dimensions parse: null    <- document cible { id: DIM_…, code: MASS, base_unit_id, is_active }
unit_translations parse: true
languages parse: true
```

- Conséquence : forme cible -> `null` -> HTTP **400 `invalid_document`**. La sauvegarde d'une unité
  dans `/admin > Ingrédients > Unités` réussit en local (`putLocal`) puis échoue côté serveur —
  l'UI affiche l'avertissement « sauvegardé localement » (`unitSavedLocal`). Toute écriture groupée
  (`/api/data/units`, `/replace`) est refusée pareillement.
- Les campagnes M4/M1 n'ont pas vu le problème : elles écrivent **par l'adaptateur** (SDK admin /
  DataStore), jamais par les endpoints.

**Correction proposée** : aligner le parse serveur sur la bascule stricte — `units` -> lecteur de la
forme cible (`parseStoredTargetUnit`), `unit_dimensions` -> `parseStoredTargetDimension`. Deux
variantes à trancher par le chef : (a) **bascule stricte symétrique** (côté serveur aussi, les
espaces non migrés ne peuvent plus écrire d'unités tant que M4 n'y est pas passé — cohérent avec
« aucun double système ») ; (b) parse **transitionnel** acceptant les deux formes (miroir du repli
transitoire de `LanguageContext`), remplacé à la bascule. Dans les deux cas, ajouter un test de
collection (modèle `i18nCollections.test.ts`) verrouillant la forme acceptée.
**Indépendance** : totale (B = rapports documentaires ; C = fichiers `core/matching` + tests —
aucun des deux ne touche `server/storage/collections.ts`).
**Statut** : code lu ; reproduction exécutée (mémoire, sans données métier) ; correction **non
appliquée** (GO requis).

### C2 — Critique : M4 casse la chaîne `base_unit_id` sur les espaces porteurs d'un registre d'époque

**Fichier** : `server/migrations/unitRegistryMigration.ts` (étape 5, construction de `baseByCode`).

**Preuve (reproduction exécutée, adaptateur mémoire — séquence M1 puis M4)** :

```
M4 unitsConverted: 35 legacyDocsRemoved: 35 integrity: 4
integrityProblems: [
 "no base unit for MASS", "no base unit for VOLUME",
 "dimension MASS: base unit link broken", "dimension VOLUME: base unit link broken"
]
```

**Cause exacte (lecture)** : `baseByCode` est construit par le constructeur `new Map([...])` avec
**deux branches concaténées** : (1) les unités de base venant des documents d'époque convertis
(`plan.matches.filter(m => m.target.isBase)`) — la branche correcte ; (2) les unités de base venant
des créations de correspondance (`createdIds.get(l.code)`). Quand **toutes** les lignes de
correspondance sont consommées par des documents d'époque (cas de tout espace amorcé par M1 :
35 correspondances -> `plan.unusedCorrespondence` vide -> `createdIds` vide), la branche 2 fournit
`undefined` et **écrase** l'entrée correcte de la branche 1 (`Map` : dernière écriture gagnante).
Résultat : `base_unit_id` n'est jamais complété en passe 2 ; les tests existants ne le voient pas
car ils n'amorcent qu'**une ou deux** unités d'époque (GRAM/MILLILITER restent alors dans
`unusedCorrespondence` -> `createdIds` peuplé -> correct).

**Impact** : sur un espace réel (M1 a tourné au démarrage du serveur), M4 produit un registre cible
dont les dimensions n'ont pas de `base_unit_id` et un rapport avec 4 problèmes d'intégrité (le
rapport **doit** être vide pour que la migration tienne — la campagne serait bloquée, mais la
migration elle-même ne s'interrompt pas). Le client strict tolère la passe 1 (`base_unit_id`
absent), donc la dérive passe inaperçue fonctionnellement (les facteurs portent la conversion).

**Correction proposée** : construire `baseByCode` en deux temps — remplir d'abord depuis les
matches, puis ne compléter **que les codes manquants** depuis `createdIds` (et refuser un
`undefined`) ; ajouter le test de la séquence complète M1 -> M4 (35 documents d'époque).
**Indépendance** : totale (fichier non touché par B ni C).
**Statut** : code lu ; reproduction exécutée ; correction non appliquée.

### M1 — Majeur : l'amorçage M1 au démarrage ressuscite les documents d'époque supprimés par M4

**Fichiers** : `server/storage/unitRegistrySeed.ts` (`seedUnitRegistry`), `server/app.ts`
(lignes 51–64 : M1 appelé **à chaque création du store**, Firestore et SQL).

**Preuve (reproduction exécutée, mémoire)** :

```
live units after M4: 35            (UNT_… uniquement)
live units after M1 re-run: 70     (35 UNT_… + 35 documents d'époque ressuscités)
doc 'kg' deleted marker: (absent)  <- la marque de suppression de M4 a été écrasée
```

**Cause** : M1 ignore l'état M4 — les documents d'époque marqués `deleted` sont exclus de ses
index (`byId`/`byLabelKey`), les documents cibles (`UNT_…`) ne portent ni `label` ni id de graine,
donc chaque unité de la graine est jugée « absente » et réécrite **en entier** (`store.put`), ce qui
supprime la marque `deleted`. Les dimensions d'époque (`mass`/`volume`) existent toujours en live
(non retirées par M4, voir m6) donc M1 les saute. Convergence seulement au **prochain** M4
(re-conversion puis re-suppression) — cycle de pollution à chaque redémarrage du serveur.

**Impact** : ressuscitation d'écriture à chaque boot (churn de révisions diffusée à tous les
appareils, registre d'époque zombie publiquement lisible — ignoré par le client strict, mais lu par
les consommateurs serveur restés en forme d'époque, cf. M2), marqueurs de suppression perdus,
M4 obligé de re-tourner indéfiniment.

**Correction proposée** : gater M1 sur l'état M4 — p. ex. ignorer l'amorçage des unités quand une
correspondance `migration_unit_ids` existe ou qu'un document `UNT_…` vit dans `units` (ou marqueur
de complétion façon `ALIASES_REMOVAL_COMPLETED`) ; à défaut, au minimum, écrire la marque
`deleted` dans le document recréé si un tombstone existait.
**Indépendance** : totale.
**Statut** : code lu ; reproduction exécutée ; correction non appliquée.

### M2 — Majeur : la validation cuisine serveur reste sur la forme d'époque

**Fichier** : `server/routes/kitchenRoutes.ts` (lignes 563–575, `loadUnits`).

**Preuve (lecture)** : `loadUnits` construit l'ensemble des unités résolvables à partir de
`BUILTIN_UNIT_OPTIONS` **plus** les documents `units` relus par `parseStoredUnitInfo` — après la
bascule stricte (documents cibles sans `label`), `parseStoredUnitInfo` rend `null` pour chaque
document du registre : l'ensemble retombe sur les seules unités intégrées. Les écritures
`/api/kitchen` (entrées du frigo) portant une unité **du registre** absente de `BUILTIN_UNIT_OPTIONS`
(unité personnalisée du super admin, ou libellé renommé) sont refusées `unknown-unit` -> 400, même
après relecture sans cache. Les noms localisés (`unit_translations`) et les codes/symboles cibles ne
sont consultés nulle part côté serveur.

**Correction proposée** : construire l'ensemble résolvable depuis la forme cible (id, code,
symbole via `unitLookupKey`) **plus** les noms de `unit_translations` (le serveur peut relire la
collection), en gardant `BUILTIN_UNIT_OPTIONS` (graine toujours fusionnée — même sémantique que
`UnitRegistryStore.registryLookup`).
**Indépendance** : totale.
**Statut** : code lu ; reproduction bout-en-bout **non exécutée** (exigerait un espace d'émulateur
en écriture — hors périmètre de l'audit) ; correction non appliquée.

### M3 — Moyen : `useCategoryNames` contourne l'engin i18n global

**Fichiers** : `src/shared/i18n/useCategoryNames.ts`, `src/features/backoffice/categories/CategoriesPage.tsx`.

**Preuve (lecture)** : `LanguageContext.localizedText` applique la règle transitoire validée —
**global d'abord** (`container.i18n.textsOf(...)`), repli champs embarqués (« read compatibility
path, never a re-introduction »). `useCategoryNames` (consommé par les pages Catégories du
backoffice et le sélecteur d'ingrédients) lit **uniquement**
`pickLocalized(language, localizedField(category, 'name'))` — jamais `textsOf('category', …)`.
Deux conséquences : (1) incohérence de résolution entre écrans dès qu'une ligne de traduction
diverge du champ embarqué ; (2) **régression garantie** à la suppression des champs embarqués
(noms de catégories vides) — exactement le lot que la bascule interdit de rater.

**Correction proposée** : dans `useCategoryNames`, résoudre par `container.i18n.textsOf('category',
id, language).name` d'abord, repli embarqué ensuite (même helper que `LanguageContext`, à factoriser
plutôt que dupliquer).
**Indépendance** : totale.
**Statut** : code lu ; correction non appliquée. *Rappel : le branchement des consommateurs
(recherche, SEO, backoffice, éditeurs) figure déjà comme étape à venir dans `evolution.md` § 13.2
du dossier i18n-dynamique ; ce constat en précise le premier fichier.*

### m4 — Mineur : format d'id physique `TRA_…` dupliqué hors du core

**Fichiers** : `src/application/catalog/CatalogAdmin.ts` (`saveUnitName` : `TRA_${unitId}-fr`
littéral), `server/migrations/unitRegistryMigration.ts` (`writeTranslations` :
`TRA_${newUnitId}-${language}` littéral), référence : `src/core/i18n/persistence.ts`
(`translationDocId`, `translationRowDoc`).

**Preuve (lecture)** : le format déterministe est une règle du core (§ 13.3–13.4 du dossier
i18n-dynamique : à valider avec le modèle final — le sweep réécrira les ids si le modèle diffère) ;
deux sites le re-codent à la main : toute évolution du format (décision ouverte documentée) devra
être corrigée en 3 endroits au lieu d'un. `saveUnitName` écrit en outre l'objet sans passer par
`translationRowDoc` (pas de normalisation du texte).

**Correction proposée** : `CatalogAdmin.saveUnitName` ->
`translationRowDoc('unit', unitId, 'fr', { name: nameFr })` ; migration M4 ->
`translationDocId(newUnitId, language)`.
**Indépendance** : totale (`CatalogAdmin.ts` hors des fichiers B/C).
**Statut** : lecture ; correction non appliquée.

### m5 — Mineur : résidus du mécanisme d'étiquettes historique

**Fichiers** : `src/core/units/info.ts` (`unitDescriptionIndex` : plus **aucun consommateur** en
production — vérifié par recherche exhaustive, seul `info.test.ts` l'exerce),
`src/core/units/registrySeed.ts` (`unitDisplayLabel` : étiquette d'affichage dérivée de la **graine
seule**), `src/features/backoffice/ingredients/IngredientEditorModal.tsx` (~ligne 78 :
`unitDisplayLabel(ingredient.default_purchase_unit_id)`).

**Preuve (lecture + recherche)** : deux mécanismes d'affichage coexistent — `unitDisplayLabel`
(graine, retourne la valeur brute quand l'id est inconnu de la graine) et
`UnitRegistryStore.unitName` (registre vivant + engin i18n, repli verbatim). Dans l'éditeur
d'ingrédient, un ingrédient migré M4 (référence `UNT_…`, `default_purchase_unit_legacy_label`
absente) affiche l'**identifiant brut** `UNT_<20 chiffres>` dans le champ unité au lieu de son nom
résolu — l'information existe (`unitRegistry.unitName`) mais n'est pas utilisée ici.

**Correction proposée** : (a) supprimer `unitDescriptionIndex` et son test (mécanisme mort) ;
(b) dans l'éditeur d'ingrédient, afficher `unitRegistry.unitName(id, …)` et garder
`unitDisplayLabel` uniquement comme repli graine, ou fusionner les deux derrière
`UnitRegistryStore` (une seule responsabilité d'affichage).
**Indépendance** : `IngredientEditorModal.tsx` est dans le périmètre d'audit de D (liste du brief) ;
B audite les données, C ne touche pas ce fichier — coordination simple à signaler.
**Statut** : lecture + recherche de consommateurs exécutée ; correction non appliquée.

### m6 — Mineur : les documents de dimension d'époque ne sont jamais retirés par M4

**Fichier** : `server/migrations/unitRegistryMigration.ts` (étape 7 : seuls les documents
d'**unité** d'époque sont marqués supprimés ; les `unit_dimensions` d'époque `mass`/`volume` avec
`label_fr` ne sont ni convertis ni marqués).

**Preuve (lecture)** : après M4, `unit_dimensions` contient les documents cibles `DIM_…` **et** les
documents d'époque `mass`/`volume` (vivant indéfiniment) ; le client strict les ignore (id sans
`code` valide -> rejetés par `parseStoredTargetDimension`), mais la collection garde un résidu
d'époque permanent, lu par les consommateurs serveur restés en forme d'époque (cf. M2), et M1 les
recrée s'ils manquent.

**Correction proposée** : ajouter à M4 le marquage `deleted` des documents de dimension d'époque
après vérification (même discipline que les unités : vérifié puis retiré, backup en repli), ou une
décision explicite de conservation consignée.
**Indépendance** : totale. **Statut** : lecture (comportement appuyé par le code, pas par une
exécution dédiée).

### m7 — Mineur : unicité des ids de catégorie non garantie entre les deux arbres, table de traduction partagée

**Fichiers** : `src/core/categories/validation.ts` (`validateCategory` vérifie l'unicité de l'id et
du nom **dans sa propre collection** seulement), `server/migrations/translationSweep.ts` (étape 5 :
les deux arbres alimentent **une** table `category_translations`, clé logique (entity_id, langue)).

**Preuve (lecture)** : rien n'empêche un id identique dans `recipe_categories` et
`ingredient_categories` (par ex. `vegetables` créé dans l'arbre recettes alors qu'il existe dans
l'arbre ingrédients). Le sweep produirait alors le **même id physique** `TRA_<id>-<lang>` pour deux
catégories distinctes : divergence signalée (`report.divergences`), jamais écrasée silencieusement —
mais la migration ne peut pas converger sans décision, et `resolveEntityTexts` renverrait le même
texte aux deux entités.

**Correction proposée** : au choix — (a) garantir l'unicité **globale** des ids de catégorie
(`validateCategory` vérifiée contre les deux arbres, à l'image de la décision régions « Option 2 »),
ou (b) espacer les lignes de traduction par arbre (clé logique (arbre, id, langue)). L'option (a)
est alignée sur la décision déjà prise pour les régions.
**Indépendance** : totale. **Statut** : lecture ; correction non appliquée.

### m8 — Mineur : coût de résolution i18n sans index

**Fichier** : `src/application/i18n/I18nStore.ts` (`rowsOf`, `textsOf`).

**Preuve (lecture)** : chaque appel `textsOf` filtre la collection entière
(`items.filter(d => d.entity_id === entityId)`) puis reconstruit la résolution ;
`LanguageContext.localizedText` est appelé par item **et par champ** à chaque rendu, et
`compareNames` (tri des listes) l'appelle O(N log N) fois. À plusieurs milliers de lignes de
traduction (une par entité+langue), le tri d'une longue liste multiplie le parcours de la collection
par le nombre de comparaisons.

**Correction proposée** : index `Map<entity_id, TranslationDoc[]>` maintenu dans `I18nStore`
(invalidé par abonnement, même modèle que les caches de `UnitRegistryStore`).
**Indépendance** : totale. **Statut** : lecture (constat analytique, aucun profilage exécuté).

### m9 — Mineur : double démarrage de l'engin i18n

**Fichiers** : `src/app/App.tsx` (lignes 18–21 : `container.i18n.start()` **puis**
`container.unitRegistry.start()`, qui démarre lui-même `deps.i18n.start()`),
`src/application/i18n/I18nStore.ts`.

**Preuve (lecture)** : `SyncedCollectionStore.start()` garde le suivi (no-op si déjà démarré) mais
`I18nStore.start()` ajoute à **chaque** appel un abonnement `refresh` par collection -> deux
abonnements par collection -> `setState` double à chaque changement (inoffensif mais contraire à
l'intention documentée : « an already-started source is a no-op guard »).

**Correction proposée** : rendre `I18nStore.start()` idempotent (garde `started`) ou ne pas
démarrer l'engin deux fois (supprimer `i18n.start()` de `App` ou de `UnitRegistryStore.start`).
**Indépendance** : totale. **Statut** : lecture.

### m10 — Mineur : portabilité SQL de la migration de suppression d'alias

**Fichiers** : `server/migrations/unitAliasesRemoval.ts` (`store.ids('unit_aliases')` /
`store.put('unit_aliases', …)`), `server/storage/collections.ts` (`unit_aliases` **absente** du
registre depuis la suppression), `server/storage/sqlStore.ts` (`ensureSchema` : une table par
collection **déclarée**).

**Preuve (lecture)** : sur Firestore, une collection absente répond vide (la migration voit 0
document). Sur l'adaptateur SQL, une requête sur une table inexistante lève — `removeUnitAliases`
échouerait sur toute base SQL créée après la suppression du registre. Aujourd'hui SQL n'est que
l'adaptateur de test (piloté, non branché) ; c'est pourtant le type de dépendance fournisseur que
la compatibilité permanente interdit de laisser implicite (§ 5 et 8 de la règle).

**Correction proposée** : garder une entrée `unit_aliases` en lecture seule dans le registre
**jusqu'à la fin du cycle de suppression** (puis retrait), ou confiner l'accès direct à la
collection dans un garde d'adaptateur documenté. **Indépendance** : totale. **Statut** : lecture.

### m11 — Mineur : piège d'ordre sweep des traductions <-> M4 sur les unités

**Fichier** : `server/migrations/translationSweep.ts` (étape 6 : les unités sont relues comme
documents d'époque — `label` pour le nom fr).

**Preuve (lecture)** : après M4, les documents `units` sont en forme cible (pas de `label`) :
`extractEntityTranslations('unit', …)` n'extrait plus rien — le sweep écrit 0 ligne, ne détecte
aucune divergence et rapporte une « convergence » muette alors que la vérification sans perte des
noms n'a simplement plus de matière. Le sweep doit donc s'exécuter **avant** M4 pour les unités —
dépendance d'ordre non consignée.

**Correction proposée** : consigner l'ordre (sweep -> M4) dans `evolution.md` et, de préférence,
faire du sweep un no-op **explicite** pour les unités déjà migrées (compteur dédié).
**Indépendance** : totale. **Statut** : lecture.

### D1–D5 — Documentation (référence en vigueur ≠ état du code)

| # | Constat | Preuve | Correction proposée |
|---|---------|--------|---------------------|
| D1 | `docs/solution/backoffice.md` § « Descriptions d'unités » décrit l'éditeur **d'époque** (libellé slugifié « c.à.s » -> `c-a-s`, kind 4 boutons radio + `inferUnitKind` prérempli, `validateUnitInfo`, description par `LocalizedField`) alors que le code implémente l'éditeur **cible** (code, symbole, dimension MASS/VOLUME, facteur, nom fr via ligne i18n à l'enregistrement) | `backoffice.md` lignes 161–175 vs `UnitsSection.tsx` / `targetUnitEditor.ts` | Réécrire la section sur l'éditeur cible (chantier documentaire, aucun code) |
| D2 | `docs/solution/produit.md` § Langues et `docs/solution/interface.md` § Langues décrivent la convention embarquée sans renvoi au dossier `i18n-dynamique` ni au statut transitoire (cible en cours d'atterrissage : core i18n, sweep, engin global déjà présents) | `produit.md` lignes 50–58 ; `interface.md` § Langues | Ajouter un encadré « transition en cours » avec renvoi au dossier d'évolution |
| D3 | `docs/roadmap.md` ligne 19 : « DT-01 (8 erreurs TS) gelées » — l'état réel du worktree est **1 erreur** (`lotF1LegacyFixture.test.ts`, réduite par les commits) | `npm run typecheck` (§ 4) | Mettre à jour la ligne d'état F2 |
| D4 | `firestore.rules` : commentaire de la section `units` encore « the id is the slugified unit label » — faux depuis M4 (ids `UNT_…` générés) | `firestore.rules` lignes 97–103 | Corriger le commentaire (aucun changement de règle) |
| D5 | La **bascule stricte du 27/11** (décision du chef : lecture cible seule, pas de repli d'époque) n'est consignée que dans des commentaires de code (`container.ts:102`, `UnitRegistryStore.ts:26`, `CatalogAdmin.ts:54`) — aucune section d'`evolution.md` (dernière : § 11.17, 27–28/11) | grep `27/11` dans `evolution.md` (1 occurrence, hors bascule) | Ajouter une section § 11.18 consignant la décision, son périmètre et les contrôles (règle permanente de traçabilité) |

### R1 — Résidu historique hors F2 (constaté en passant)

`src/core` porte des textes d'erreur affichables en français (92 occurrences de messages
littéraux, dont `validateRecipe`/`validateIngredient`) — la règle « aucun texte affiché en dur »
veut des codes traduits par l'interface ; les écrans traduisent déjà par code de champ, le
littéral du core est une duplication morte. Convention **préexistante** à F2 (à absorber par un lot
textes dédié), consignée ici uniquement pour ne pas la perdre de vue. **Statut** : lecture ; aucune
action proposée dans ce chantier.

---

## 3. Points vérifiés sans écart (périmètre du brief)

1. **Architecture i18n globale** : `src/core/i18n` (modèle strict par entité, relecture jamais
   réparée, résolution sur la chaîne de repli partagée), `persistence.ts` (enveloppe versionnée,
   marque `deleted` transporté, id = code pour les langues), `sweep.ts` (extraction idempotente,
   vérification `missing`/`different`/`invented`, étapes sans id comptées et sautées),
   `I18nStore` (résolution déléguée au core, repli documenté), règles Firestore des 7 collections
   (lecture publique, écriture `canPublish()` + `isValidId` + écriture versionnée) — cohérents avec
   `evolution.md` § 13 (i18n-dynamique) et le cadre § 11.16. Les champs embarqués restent la
   convention en vigueur jusqu'au sweep réel (état transitoire documenté, repli de lecture de
   `LanguageContext` conforme à la décision 26/11).
2. **Registre des unités — forme cible** : `targetModel.ts` (pas de dimension COUNT, symboles
   vrais, facteurs jamais inventés, intégrité C3), lecteurs stricts côté client, aucun
   consommateur ne lit `unit_aliases` ni une forme legacy **côté client** (recherche exhaustive :
   les occurrences restantes sont des commentaires historiques, la migration de suppression, le
   nettoyage IndexedDB et les tests M1/M4 d'époque) ; `UnitRegistryStore` compose graine + vivant +
   i18n, noms jamais lus dans un champ legacy.
3. **Suppression `unit_aliases`** : collection retirée du registre, règles Firestore sans match,
   cache IndexedDB supprimé à l'upgrade (v8), migration `unitAliasesRemoval` scoped + marqueur +
   rollback, idempotence testée (l'échec de test connu est l'absence d'artefact de campagne, cf. § 4).
4. **Garde d'identifiants (§ 8 bis)** : `isValidId` (règles) = `^[a-zA-Z0-9_-]{1,128}$`, endpoints
   `/api/data/:name/:id` même motif — compatibles avec tous les ids en jeu (`UNT_…`/`DIM_…`
   20 chiffres, slugs historiques, `iu_<ing>_<unit>`, `TRA_<entityId>-<lang>` — le suffixe langue
   ne contient jamais `-` (ensemble fermé), pas de `/`, jamais `__…__`), `languages` id = code.
   Aucune donnée existante exclue.
5. **Migrations** : `regionIdMigration` (plan persisté, atomique par pays, adresses remappées,
   vérification finale), `translationSweep` (convergence, divergences jamais écrasées), M4
   (correspondance durable, reprise) — **hors** les deux défauts C2/M1 et la résiduelle m6.
6. **Compatibilité Firestore/SQL** : la voie unitaire complète passe, dont `describeDataStore`
   sur Firestore/mémoire/SQL-SQLite ; l'écart « colonne `data` JSON » de l'adaptateur SQL de
   préparation reste l'écart **enregistré** (dossier i18n-dynamique) ; le pilotage relationnel
   (`relationalPilot.ts`) reste confiné au domaine identité, jamais branché.
7. **Backoffice/API/textes** : `defineTexts` rend une traduction manquante **incompilable**
   (vérification par le type, 4 variantes) ; `UnitsSection`/`UnitEditorModal`/`IngredientEditorModal`
   consomment `useBackofficeText` et `format` — aucun libellé en dur détecté dans les écrans du
   périmètre ; garde d'architecture verte (incluse dans la voie unitaire).
8. **Suites et états connus** : cf. § 4 — conformes aux états annoncés.

---

## 4. Contrôles exécutés (preuves)

| Contrôle | Commande | Résultat | Statut |
|---|---|---|---|
| État de départ | `git log -1`, `git status` | `79edb34`, arbre propre — **divergence avec `aa14f5a` attendu** (2 commits docs au-delà, ascendance vérifiée) | exécuté |
| Types | `npm run typecheck` | **1 erreur** (`lotF1LegacyFixture.test.ts` TS2345, DT-01 gelée) — conforme à l'état annoncé | exécuté |
| Lint | `npm run lint` | **1 erreur préexistante** (`entityId.test.ts`, paramètre inutilisé) | exécuté |
| Voie unitaire complète | `npx vitest run --project unit` | **1 340 passés / 7 skips / 1 échec** = `unitAliasesRemoval.test.ts` (artefact `.vitest/audit-unit-aliases-2026-11-27/unit_aliases-before.json` absent du worktree — préexistant, chantier propriétaire, non reproduit ni contourné) | exécuté |
| Sous-suites ciblées | `core/i18n` + `core/units` (168 ✓) ; `server/storage` + `dataRoutes` + `seoRoutes` + `infrastructure` (222 ✓, 7 skips) ; `architecture` + textes backoffice (28 ✓) ; `features/backoffice` (12 ✓) | toutes vertes | exécuté |
| Reproduction C1 | script temporaire (mémoire) : `collectionSpec('units').parse(document cible)` | `null` (refus serveur confirmé) | exécuté |
| Reproduction C2 + M1 | script temporaire (mémoire) : séquence M1 -> M4 -> M1 | 4 problèmes d'intégrité M4 ; 35 résurrections après re-M1 | exécuté |
| Émulateur / données métier | — | **aucun accès, aucune écriture** (garde respectée) | — |

Journal des reproductions (scripts temporaires retirés du dépôt — cf. § 6) :

```
C2+M1 : M4 unitsConverted: 35  legacyDocsRemoved: 35  integrity: 4
        integrityProblems: ["no base unit for MASS", "no base unit for VOLUME",
                            "dimension MASS: base unit link broken",
                            "dimension VOLUME: base unit link broken"]
        live units after M4: 35 (UNT_… uniquement)
        live units after M1 re-run: 70 — doc 'kg' deleted marker: (absent)
C1    : units parse: null ; unit_dimensions parse: null ;
        unit_translations parse: true ; languages parse: true
```

---

## 5. Corrections proposées — périmètre et dépendances (GO requis avant toute modification)

| Priorité | Correction | Fichiers à modifier | Dépendances | Indépendance B/C |
|---|---|---|---|---|
| 1 | C1 — parse serveur de la forme cible (`units`, `unit_dimensions`) + test de collection | `server/storage/collections.ts`, nouveau test modèle `i18nCollections.test.ts` | décision du chef : bascule stricte symétrique ou parse transitionnel | oui |
| 2 | C2 — `baseByCode` : compléter seulement les codes manquants, refuser `undefined` ; test séquence M1->M4 complète | `server/migrations/unitRegistryMigration.ts` + `.test.ts` | aucune | oui |
| 3 | M1 — gate de M1 sur l'état M4 (correspondance ou marqueur) ; test re-M1 après M4 | `server/storage/unitRegistrySeed.ts` (+ `.test.ts`) | à coordonner avec C2 (même collection de migration) | oui |
| 4 | M2 — `loadUnits` sur la forme cible + noms `unit_translations` (+ graine) | `server/routes/kitchenRoutes.ts` | après décision C1 (même bascule) | oui |
| 5 | M3 — résolution global-d'abord dans `useCategoryNames` | `src/shared/i18n/useCategoryNames.ts` | convention transitoire déjà validée | oui |
| 6 | m4 — ids `TRA_…` via `translationDocId`/`translationRowDoc` | `src/application/catalog/CatalogAdmin.ts`, `server/migrations/unitRegistryMigration.ts` | m4 | oui |
| 7 | m5 — retrait `unitDescriptionIndex` (+ son test) ; affichage du nom résolu dans l'éditeur d'ingrédient | `src/core/units/info.ts` (+ `.test.ts`), `IngredientEditorModal.tsx` | signaler le fichier au chantier B avant d'y toucher | oui |
| 8 | m6 — marquage des dimensions d'époque par M4 (ou décision de conservation) | `server/migrations/unitRegistryMigration.ts` | avec C2 | oui |
| 9 | m7 — décision unicité globale des ids de catégorie (à arbitrer, aucune écriture sans GO) | `src/core/categories/validation.ts` ou clé du sweep | décision du chef (symétrie « Option 2 » régions) | oui |
| 10 | m8/m9 — index par `entity_id` dans `I18nStore` ; `start()` idempotent | `src/application/i18n/I18nStore.ts`, `App.tsx` ou `UnitRegistryStore.ts` | aucune | oui |
| 11 | m10/m11 — registre `unit_aliases` lecture seule transitoire (ou garde SQL documentée) ; ordre sweep->M4 consigné + compteur explicite | `server/storage/collections.ts`, `translationSweep.ts` | avec C1 | oui |
| 12 | D1–D5 — mise à jour documentaire | `docs/solution/backoffice.md`, `docs/solution/produit.md`, `docs/solution/interface.md`, `docs/roadmap.md`, `firestore.rules` (commentaire), `evolution.md` § 11.18 | après corrections si GO (D5 consigne la bascule ; les autres peuvent partir avant) | oui |

**Ordre proposé** : C2 + C1 (serveur) -> M1 -> M2 -> le reste. Les corrections C2/M1/C1 sont
indépendantes entre elles au niveau fichiers mais partagent la **même décision de bascule** :
les trancher ensemble en une revue unique du chef.

---

## 6. Périmètre de commit proposé (aucun commit effectué)

1. **Ce rapport** : `preuves/audit-transversal-coherence-f2-2026-11-28.md`.
2. **`evolution.md`** : nouvelle section § 11.18 « Audit transversal de cohérence (chantier D) » —
   synthèse des constats, statuts à 5 dimensions, consignation de la bascule stricte du 27/11 (D5),
   renvoi au rapport.
3. **`docs/roadmap.md`** : ligne d'état F2 — chantier D livré ; correction DT-01 (8 -> 1 erreur, D3).

Rien d'autre : **aucun code, aucune donnée, aucune règle** dans ce commit tant que le GO de
correction n'est pas donné (§ 5).

### Résidus à arbitrer avant commit (besoin d'un GO explicite)

- **4 scripts temporaires** de reproduction restent dans `.vitest/audit-f2-coherence-2026-11-28/`
  (répertoire ignoré par Git — vérifié `git check-ignore`) : la suppression a été **refusée par
  l'outil** sans autorisation explicite ; ils sont hors livrable, mais demandent un GO pour être
  retirés conformément à la règle permanente.
- **`package-lock.json` modifié** par `npm install` (réordonnancement de 3 lignes dans les
  dépendances racine, aucune version changée — vérifié par diff) : la restauration
  (`git checkout -- package-lock.json`) a été refusée par l'outil sans autorisation explicite ;
  demander le GO pour restaurer le fichier à l'état du dépôt (il ne doit **pas** être commité).

---

## 7. Points ouverts (à trancher, aucun actionnable sans GO)

1. **Bascule serveur** (C1) : stricte symétrique ou parse transitionnel ? — conditionne M2.
2. **M4 sur espaces réels** : la campagne `demo-chnawa-f1` a migré un registre **vide** (création
   depuis la correspondance) ; tout espace réel amorcé par M1 déclenchera C2 — corriger C2/M1
   **avant** toute campagne M4 sur données réelles.
3. **Ordre sweep <-> M4** (m11) : consigner « sweep avant M4 pour les unités ».
4. **Unicité des ids de catégorie entre arbres** (m7) : Option 2 régions transposée, ou clé par
   arbre — décision du chef.
5. **Fallback régions** : repli derja -> **fr** (chaîne partagée) vs repli historique derja -> **ar**
   (`Region`, commentaire du type) — décision déjà signalée ouverte (`evolution.md` i18n-dynamique
   § 13.4), toujours non tranchée ; le commentaire du type `Region` annonce encore l'ancien repli.
6. **Coûts/SEO sur la graine seule** : `purchaseUnits`/`unitDisplayLabel` (coûts, SEO) résolvent
   par la graine uniquement ; le branchement du registre vivant aux frontières quantitatives reste
   la suite du lot F2-L2-c (déjà consigné § 11.10) — rien de nouveau, rappel de dépendance.
7. **`c.à.s / L`** : toujours non résolu (présence seule) — inchangé, rappel.
8. **flake `seo.catalog.test.ts`** (une passe, passe seul) et **flake contractuel Q2** : maintenus
   ouverts conformément au cadre § 11.16.11 — non reproduits dans cet audit.

---

## 8. Conformité aux contraintes du chantier

- Lecture seule au premier passage : **aucun fichier du projet modifié** (hors résidus § 6 à
  arbitrer) ; aucun test modifié ; tsc resté à 1 erreur (DT-01) ; aucune donnée métier touchée ;
  aucun espace d'émulateur accédé ; aucune suite émulateur relancée ; aucun push/PR/merge/release.
- Scripts temporaires confinés et identifiés dès la création (`tmp-*` sous
  `.vitest/audit-f2-coherence-2026-11-28/`, ignoré par Git) ; leur retrait attend un GO (§ 6).
- Rapport en français ; aucun texte en dur introduit (aucun code produit).
