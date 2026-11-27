# Suppression complète de `unit_aliases` — bilan des vérifications et plan d'exécution (2026-11-27)

**Objet** : préparation de la suppression **complète** de la structure `unit_aliases`
(décision du chef 27/11 — la structure entière, pas seulement ses 21 lignes de données),
remplacée par le registre centralisé des unités et son mécanisme strict de résolution.
**Aucune suppression (données, collection, code ou configuration) n'a été exécutée** —
ce document est le bilan soumis au GO final du chef.

## 1. Point de contrôle des identifiants — LEVÉ

- L'espace isolé (`demo-chnawa-i18n-sweep`) porte un registre **35 unités à ids de slug**
  (0 id `UNT_…`) : le registre y a été créé par le registre M1 dérivé du code, pas par M4.
- Les **21 cibles d'alias correspondent toutes à des unités existantes** : 0 cible
  manquante (preuve : `.vitest/audit-unit-aliases-2026-11-27/removal-dossier.json`,
  `aliasTargetsMissing: []`).

## 2. Couverture fonctionnelle des 21 formes écrites — 21/21 sans `unit_aliases`

- **18/21 par le registre vivant** (id, code, symbole, nom localisé i18n) : `c.à.s`,
  `c.à.c`, `pièce`, `pincée`, `tête`, `boîte` (4 variantes), `barquette (250 g)`,
  `brique (20 cl)`, `paquet (10 pcs)`, `paquet (500g)`, `tablette (100 g)`,
  `100 g`, `200 g`, `250 g`, `50 g`, `500 g` (preuve détaillée :
  `writtenFormsResolved` dans `removal-dossier.json`) ;
- **3/21 par les jetons runtime du seed** (tables du code, rien de persisté) :
  `gr` (`src/core/units/units.ts:18`, `MASS_UNITS`), `litre` et `litres`
  (`src/core/units/units.ts:15`, `VOLUME`) — exactement le mécanisme strict qui
  remplace les alias (resolution id/code/symbole/noms localisés + jetons dérivés) ;
- **aucune dépendance résiduelle** : la lecture ne passe plus jamais par la collection.

## 3. Consommateurs résiduels — recherche exhaustive

| Site | État |
|---|---|
| Client (core, application, features, infrastructure) | 0 lecteur — collection retirée du contrat (`01a2ed4`) ; IndexedDB : boutique **déjà supprimée** à l'upgrade (DB_VERSION 8) |
| Serveur (`server/`) | 0 référence fonctionnelle : `collections.ts` ne déclare plus la collection ; seuls 2 **commentaires** subsistent (`server/storage/unitRegistrySeed.ts:5`, `server/migrations/unitRegistryMigration.ts:19`) — M1 n'écrit plus d'alias |
| Migrations/seeds/fixtures | aucun script ou fixture n'écrit ni ne relit `unit_aliases` |
| Tests | aucun test ne dépend de la collection persistée (les jetons runtime du seed restent testés — ils sont le mécanisme de remplacement) |

**Distinction structurante** : ce qui disparaît est la structure **persistée**
(collection, lignes, configuration) ; les **jetons d'alias runtime** dérivés des tables
du code (`RegistryUnitAlias` en mémoire, `createMemoryRegistry(records, aliases)`)
**restent** — ils constituent la résolution stricte qui la remplace (rien de stocké).

## 4. Sauvegarde et restaurabilité — CONFIRMÉES

- `.vitest/audit-unit-aliases-2026-11-27/unit_aliases-before.json` : dump complet des
  21 lignes (forme homogène `{alias, id, revision, unit_id}`, 0 marqueur de suppression) ;
- restauration possible en réécrivant les 21 documents (le serveur les accepte en
  compatibilité) — une suppression est donc **réversible**.

## 5. Environnements et stockages concernés

| Espace | Lignes `unit_aliases` | Registre |
|---|---|---|
| `demo-chnawa-i18n-sweep` (isolé) | **21** | 35 unités (ids de slug) + 2 dimensions + 35 traductions |
| `demo-chnawa-f1` | **0** (vérifié à l'inventaire M4) | 35 unités cibles `UNT_…` |
| Production | **non présumée** — la campagne ne dispose d'aucun accès ; l'inventaire de tout environnement réel est un prérequis du GO d'exécution (le chef seul peut le fournir) |

## 6. Plan d'exécution proposé (soumis au GO final)

1. **Migration de suppression** `server/migrations/unitAliasesRemoval.ts` (convention
   `regionIdMigration`) : (a) dump de contrôle de la collection (artefact daté) ;
   (b) vérification « 0 lecteur + couverture 21/21 » rejouée ; (c) suppression
   **physique** des documents puis de la collection ; (d) marqueur de complétion
   persisté (`migration_unit_ids` famille d'artefacts ou document dédié).
2. **Idempotence** : marqueur de complétion + collection vide = 0 écriture à la
   seconde exécution ; reprise = reprise depuis la marque et la sauvegarde.
3. **Réversibilité** : restauration possible depuis la sauvegarde archivée.
4. **Traçabilité** : rapport de preuve distinct (volumes, ids supprimés, couverture
   observée, contrôles, anomalies éventuelles — toute anomalie conservée et signalée).
5. **Code** (incrément de nettoyage, après l'exécution) : mise à jour des 2
   commentaires obsolètes + toute référence documentaire devenue sans objet ; la
   correction oxlint `entityId.test.ts` reste un correctif distinct.
6. **Non-touchés** : les 328 lignes orphelines `region_translations` (analyse
   distincte), l'éditeur backoffice (incrément séparé), le tableau d'audit consolidé
   des ingrédients (revue du chef avant application), aucun push/PR/merge/release.

## 7. Risques et limites

- L'exécution sur un **environnement réel** exige l'inventaire préalable de ce
  dernier par le chef (sauvegarde avant/après obligatoire, jamais présumée).
- Les formes composées (`100 g`, `paquet (500g)`) résolvent par le **nom localisé**
  des unités correspondantes — si le super admin renomme une unité, la forme écrite
  historique ne résoudra plus par le nom (elle reste résoluble par id) : conséquence
  assumée du mécanisme strict, consignée.
- La suppression de la collection physique elle-même (au-delà des 21 documents) est
  faite par l'adaptateur admin ; aucune règle Firestore ne la mentionne déjà.
