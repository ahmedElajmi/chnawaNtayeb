# Moteur MySQL du contrat DataStore (GO M1 — lot B)

> GO M1 exécuté le 08/12/2026 · Famille : donnees-moteur · Base de décision :
> arbitrage « option 3 » (contrat DataStore préservé, tables relationnelles
> typées) · Statut : **implémentation livrée, campagne 1628/1628 sans skip** ·
> Mise à jour : GO M1 (rapport §11 ci-dessous)

## 0. Décision de fond (rappel)

Le moteur documentaire générique quitte Firestore pour MySQL, **sans hybridité** :
aucun fallback Firestore, aucune colonne JSON/JSONB portant une donnée métier,
aucune reprise des violations du prototype SQL (`sqlStore` : id TEXT, document JSON).
Le contrat `server/storage/contract.ts` (types du moteur + `describeDataStore`)
reste l'interface de référence : seul le magasin sous-jacent change.

## 11. Rapport final du GO M1

### 11.1 Diff (contenu du lot)

**Nouveau moteur (seule couche SQL de l'infrastructure DataStore)**

- `server/storage/mysqlStore.ts` — `createMysqlStore(knex)` :(store du contrat
  sur MySQL) ;
  - quatre tables partagées, normalisées et typées : `storage_docs`
    (collection, doc_id VARBINARY, revision, deleted TINYINT, updated_at),
    `storage_fields` (marche préfixe : ordinal BIGINT UNSIGNED, parent BIGINT UNSIGNED,
    path TEXT, kind TINYINT UNSIGNED, val_num DOUBLE, val_text MEDIUMTEXT),
    `storage_query` (index de requête : str_value MEDIUMTEXT indexée par préfixe 191,
    num_value DOUBLE), `storage_revisions` (compteur par collection) ;
  - schéma `ensureMysqlStorageSchema`, remise à zéro `resetMysqlStorageTables`,
    exports `STORAGE_TABLES` (audit d'architecture) ;
  - matérialisation par réassemblage des rangs (marqueurs objet/tableau
    reconstruits par marche préfixe) ;
  - écritures : `transact` (lecture **verrouillante** `FOR UPDATE`/`FOR SHARE` du
    document existant), `commit` (garde reli **sous verrou** — un perdant de garde
    ne peut plus écraser l'index via une lecture snapshot REPEATABLE READ) ;
  - révisions : compteur pris **dans la transaction** d'écriture (`next + 1`) —
    un rollback ne laisse ni trou ni réutilisation ; un commit n'émet qu'un
    tie-set par collection, strictement croissant ;
  - `page()` rejoint `storage_docs` en base (paginateur + fenêtre + filtre A-3
    déclaratif : **jointures d'égalité/préfixe d'abord**, puis WHERE) ; un
    `/where` sur un champ non mappé reste refusé (400) ;
  - sémantique contractuelle : `get` relit les marqueurs `{deleted:true}`
    (aligné sur le blueprint memory) ; pages/feeds/collections étrangères les
    filtrent et le feed livre `removedIds` ;
  - insertions de rangs fragmentées par paquets de 500 (documents pleins-quota
    de `/api/kitchen` ≈ dizaines de milliers de rangs) ; colonnes `val_text` /
    `str_value` en **MEDIUMTEXT** (une chaîne métier légale peut approcher 3 Mo) ;
  - conflits classés dans `conflicts.ts`/`conflictUtil` (deadlock/lock-wait →
    `lock_lost`, dup-entry → `unique_lost`) ; budget de rejeux inchangé.
- `server/testing/mysqlStorage.ts` — fixture de campagne : base jetable par
  suite (`recipe_project_m1_<pid>_<hex8>`), provisionnée par root, GRANT limité
  à l'app du test, DROP à la fermeture ; **sweep des bases orphanes uniquement
  des PID morts** (via `/proc`) — la donnée d'un worker vivant n'est jamais
  molestée ; `mysqlStorageConfigured` ; `fresh()` remet le store en file
  d'attente derrière un reset déterministe (aucune suite ne dépend d'une autre).

**Sélecteur d'application (B-1)**
- `server/app.ts` : `createDataStore` n'accepte plus que `firestore | mysql` ;
  le cas mysql établit la connexion (`readMysqlConfig`), assure le schéma,
  seed le registre d'unités, puis sert le store MySQL. Fail-closed vérifié :
  MySQL incomplet ⇒ sélection refusée (`app.test.ts`).

**Suites adaptées au moteur MySQL réel** (fin de `createMemoryDataStore` et
`createSqlStore` dans les tests) — toutes exécutables en parallèle sur des
bases jetables distinctes :

- `server/storage/mysqlStore.test.ts` — 26 scénarios de contrat `describeDataStore`
  sur MySQL réel + discipline « base jetable ≠ base configurée » ;
- `server/storage/contention.test.ts` — jambes memory/sqlite supprimées ; deux
  pools sur UNE base jetable : séquence de révisions, transactions concurrentes,
  gardes, catch-up sous écritures, G-DIR T1–T5, T4, rollback, budget rejeux C3 ;
- `server/routes/dataRoutes.test.ts`, `kitchenRoutes.test.ts`,
  `kitchenRoutes.stock.test.ts`, `kitchenHistory.test.ts`,
  `kitchenRegistryPreload.test.ts`, `kitchenProtocolGate.test.ts`,
  `server/routes/kitchenStockConvergence.test.ts` (jambe backend MySQL),
  `server/storage/gateway.test.ts`, `perfSmoke.test.ts` (jambe MySQL),
  `server/seo.catalog.test.ts`, `server/storage/unitRegistrySeed.test.ts`,
  `server/routes/cutoverU2.e2e-mysql.test.ts`, `src/infrastructure/http/siteAuth.integration.test.ts`
  (application réel `DATA_STORE=mysql`, base jetable), `server/app.test.ts`
  (sélection + fail-closed + serve 200) ;
- `server/migrations/{regionIdMigration,translationSweep,unitAliasesRemoval,unitRegistryMigration}.test.ts`
  — fournil identique (`m1().fresh()`).

**Corrections découvertes par les campagnes** (aucune imposée plus tard) :
- TINYINT/BIGINT lus en string par mysql2 (`deleted`, ordinals, kinds, parents)
  ⇒ normalisation numérique systématique en lecture ;
- `page()` sans filtre rejoignait `storage_query` inconditionnellement (les
  collections non déclarées revenaient vides — `units`/`unit_translations`) ⇒
  restructuré autour de `storage_docs` ;
- ordres de bindings SQL du paginateur corrigés ;
- garde perdue écrasait l'index (lecture REPEATABLE READ) ⇒ relecture
  verrouillante du garde dans `commit` ;
- `stripUndefined` appliqué dans `writeOne` ;
- scan O(collection) de matérialisation ⇒ filtre `doc_id IN (?)`.

### 11.2 Suppressions justifiées (B-2/B-5, usage vérifié = zéro import)

| Fichier | Motif |
| --- | --- |
| `server/storage/memoryDataStore.ts` + `.test.ts` | moteur memory supprimé au profit du MySQL réel ; plus aucun import |
| `server/storage/sqlStore.ts` + `.test.ts` | prototype SQL ANNONCÉ comme représentant final mais en réalité un représentant TRONC (TEXT id + colonne JSON) ; ses garanties de compat ne se GÉNÉRALISENT pas ; ses violations ne sont PAS reprises |
| `server/storage/relationalPilot.ts` + `.test.ts` | prototype préparatoire à généralisation ; son rôle est RÉALISÉ par le moteur livré ; plus aucun import |
| `scripts/sql/import-json.ts` | import éditorial couplé à `sqlStore`. Réécrire en M3 sur les tables métier (pas l'adaptateur générique). |
| `scripts/benchmarks/datastore-100k.ts` | benchmark séquencé autour de memory/sqlite ; refonte (KPI moteur MySQL) repoussée à M2 |
| `scripts/diagnostics/sqlite-{throughput,contention}-diag.ts` | diagnostiques SQLite sans valeur après la suppression |
| `scripts/diagnostics/gdir-repro.ts`, `seed-lot262.ts` | repro/seed lié au moteur documentaire memory — sans usage restant (grep zéro) |
| Section « Bascule SQL » de `docs/solution/donnees-sync.md` | réécrite vers la vérité moteur MySQL (le doc décrivait un branchement Knex qui n'arrivera jamais tel quel) |

**Dérogations documentaires explicables** : `docs/encyclopedie/donnees/*` cite
d'anciens outils CONSERVER (historique de lot). L'historique est intact ; seule
la décision OPÉRATIVE l'a emporté (suppression des scripts sans usage restant,
audit-phase-a référence historique maintenue).

### 11.3 Campagne (preuve)

- **Lanée complète sans émulateur** : 165 fichiers, 1599 passed, skip = 29
  (jambes firestore-lane seulement, résolues par la recette émulateur), 0 fail.
- **Recette émulateur** (`firebase emulators:exec` + vitest) :
  **Test Files 165/165 passed · Tests 1628/1628 · 0 skipped · 0 failed**.
- tsc `-p tsconfig.json` : zéro erreur après le lot complet.
- prettier : **tous** les fichiers du lot passent `--check` (22 fichiers
  restylés au passage, dont ceux portés par la dette F2).
- Bases jetables : **aucun subresidu** (`recipe_project_m1_%` : 0 ligne dans
  `information_schema`) ; la base configurée n'a JAMAIS été touchée par les tests.
- Émulateur firestore : requis pour les jambes `firestoreStore.*` du lot
  convergent (lane emulator) — inchangé, conforme à la recette.

### 11.4 Périmètre collections (support moteur)

Toutes les collections du registre sont portées par le moteur (4 tables
génériques). Mappings requis : `QUERYABLE_FIELDS` par collection (users,
email_index, `*_versions`, `*_workspace`, `kitchen_history`, suites). Le
fournil `/api/kitchen` passe le contrat plein-quota (chunk 500 rangs,
MEDIUMTEXT). Hors périmètre du lot : migrations des données de production
(export/import Firestore), seed éditorial relationnel (M3).

### 11.5 Exclusions & objectifs repoussés

- **M2** : KPIs/benchmark du moteur MySQL ; instrumentation `MATCHED/COPIED`.
- **M3** : import éditorial relationnel ; éventuels index métier dédiés.
- **Migrations prod** : hors lot — approuver un GO DÉDIÉ (cutover) avant toute
  migration de données réelles.
- **better-sqlite3 (`package.json`)** : dépendance restée posée (aucun code
  restant l'importe). Retrait de dépendance = lot lockfile à part, recommandé
  dans le prochain lot.

### 11.6 Risques résiduels identifiés (à traiter avant le GO M2)

- **D1** — latence brute par écriture (~8 aller-retours/put) : acceptable pour
  l'unité, mais le bench M2 (re-écrit sur MySQL) devra mesurer le put réel et
  justifier un condensé en cas de latence objective (possible : UPSERT doc sans
  SELECT préalable, insertions de rangs groupées).
- **D2** — empreinte de connexions : chaque suite ouvre son propre pool (max 10) ;
  l'agrégat des suites parallèles s'approche de la limite serveur (151 connexions
  par défaut docker). Le sweep des bases jetables ne supprime QUE celles dont le
  PID propriétaire est mort (via `/proc`) ; après un crash interrompu, un run
  suivant effectue ce sweep à l'ouverture.
- **D3** — `kitchenStockConvergence.test.ts` : jambe emulator (firestore) et
  jambe MySQL coexistent ; la jambe firestore sera SUPPRIMÉE avec le cutover réel
  (go dédié).
- **D4** — le lot n'entretient pas la dette de formatage historique : 67 fichiers
  antérieurs restent non conformes à prettier hors périmètre M1 (dette F2 assumée) ;
  tous les fichiers touchés par le lot passent `--check`.

### 11.7 Recommandation (GO M2)

Dérouler **M2** (KPIs moteur sur MySQL réel + instrumentation sync) puis la
dette prettier restante (67 fichiers. Malgré la dette, tsc/vitest sont verts) ;
**GO cutover données** après M2, avec import éditorial en M3.

### 11.8 État Git

- HEAD `1071341`, branche `feature/stock-unification` ; stash intact (`stash@{0}`).
- Statut : lot M1 = modifications + suppressions ci-dessus + `mysqlStore.ts`,
  `mysqlStore.test.ts`, `mysqlStorage.ts` (nouveaux non suivis) + `docs/solution/architecture-backend.md`.
- Exclusions d'archives intactes (`.audit-stock/`, `deploy/`, `preuves/outils/`,
  `matching-report.ts`).
- **Aucun commit pour le GO M1** — push/merge en attente d'autorisation.
