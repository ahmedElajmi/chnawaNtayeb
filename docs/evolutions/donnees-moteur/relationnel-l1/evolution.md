# Lot L1 — Migration relationnelle des référentiels et synchronisation unifiée

> Statut : **implémenté (GO L1)** — dossier d'exécution. Aucune bascule Firestore n'est
> touchée : les quatre collections migrées deviennent relationnelles côté MySQL ; le
> reste du catalogue reste documentaire jusqu'à son propre lot.

## 1. Objectif

Premier lot de la transformation **100 % relationnelle** (conception `relationnel-globale`,
arbitrage Option 1 retenue par le chef) :

1. créer le **journal de synchronisation relationnel** (`sync_state`, `sync_changes`) et
   garantir le protocole de curseur du contrat A8 ;
2. faire quitter à quatre **référentiels** le DataStore générique : `recipe_categories`,
   `ingredient_categories`, `countries`, `languages` — tables dédiées, repositories
   transactionnels, mêmes endpoints ;
3. **raccorder le Stock** (domaine déjà relationnel) au journal commun, sans second
   protocole et sans outbox spécifique ;
4. préparer les contrats A9 (outbox) : doc_id de journal, sémantique de tombstone,
   isolation par propriétaire — documentés ci-dessous, implémentation client hors L1.

Périmètre non touché : recettes/ingrédients/units (L2/L3), review/publication (L4),
sections kitchen (L5), matching/settings/themes (L6), cutover (L8).

## 2. Migrations

| Id                 | Contenu                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `007_sync_journal` | `sync_state(collection_id PK, last_revision BIGINT, updated_at)` + `sync_changes(collection_id, revision, doc_id(160), scope(64), deleted, changed_at)` PK `(collection_id, revision)`, index `(collection_id, scope, revision)`                                                                                                                                                            |
| `008_referentials` | `recipe_categories` / `ingredient_categories` (id PK, parent_id self-FK RESTRICT, noms en colonnes, sort_order, icon, built_in, revision, timestamps), `countries` (id PK 2, dial CHECK, enabled, postal_digits, revision, timestamps), `country_regions` (PK (country_id, region_id), CASCADE vers le pays), `languages` (code PK, dir CHECK, is_active, sort_order, revision, timestamps) |

Conventions inchangées : DATETIME(3) UTC côté serveur, FKs nommées, CHECKs défense en
profondeur (le core reste la source de règles), `createIfMissing`/`createIndexIfMissing`
pour la réexécution idempotente du runner.

## 3. Le journal et la preuve de curseur (contrat A8)

Une écriture métier synchronisable appelle `recordSyncChanges(trx, collection, entries)`
**dans la même transaction** qu'elle :

- **en premier** : `SELECT last_revision FROM sync_state WHERE collection_id = ? FOR UPDATE` ;
- la ligne d'état est créée seulement si absente (premier écrit) puis relue sous
  `FOR UPDATE` — **jamais d'`INSERT IGNORE` sur une ligne existante** : le verrou de
  contrôle de duplication prend un verrou partagé et deux concurrents qui montent S→X
  s'entrebloquent (anomalie observée et corrigée lors du lot) ;
- les révisions `last+1 … last+n` sont attribuées aux entrées, l'état avance,
  les lignes de journal sont insérées — le tout dans la transaction de l'appelant.

**Garantie** : tous les écrivains d'une collection sérialisent sur LA ligne
`sync_state` de cette collection. L'ordre des révisions est donc l'ordre des COMMITS,
sans trou visible : un client qui a consommé la révision N ne peut manquer aucun
changement commis ≤ N, et ne peut jamais avancer au-delà d'un changement non commis
(un incrément non commis est invisible et non réservé). Le curseur composite
`{ revision, id }` reprend exactement après la dernière ligne délivrée même au sein
d'une égalité (ordre `(revision, doc_id)`).

**Regle de reprise stricte** (parité avec le moteur générique) : un curseur au-delà de
la dernière révision répond vide — un client plus loin que le serveur reste en
l'attente de son mécanisme de refresh complet (`fullRefreshAfterMs` = 30 j côté client,
rétention de journal 60 j côté serveur : un appareil absent < 30 j rattrape toujours
avant la purge). Un redéploiement/reset de moteur exige le bump documenté du cache
client (`DB_VERSION` IndexedDB — mécanisme existant).

**Coalescence** : la page de journal est réduite au DERNIER état de chaque document
(mise à jour ×2 = un item avec la révision la plus récente ; écrit puis supprimé = le
seul tombstone). La position du curseur provient toujours des lignes brutes (jamais du
contenu coalescé) — la pagination reste exacte.

**Rétention** : `purgeSyncJournal(db, cutoff)` — maintenance hors des chemins
d'écriture, jamais dans une transaction métier. Appel opérateur (CLI future), cutoff
par défaut documenté : 60 jours.

## 4. Le domaine référentiel migré

Nouvelle couche (stratification inchangée) :

- `server/referentials/referentialRepository.ts` — le **port** (`RelationalCollectionSource`,
  `OwnerScopedFeed`, `RelationalSyncFarms`) : la même forme de contrat que le
  `DataStore` (`changes/get/ids/put/remove/findWhere`), donc les routes n'apprennent
  rien de nouveau ;
- `server/infrastructure/mysql/referentialRepository.ts` — l'**adaptateur** des quatre
  collections : une écriture = une transaction atomique (lignes métier marquées de la
  révision + lignes de journal) ; violation FK (`parent_id` inconnu) → erreur
  `invalid_document` (400), jamais un 500 ;
- `server/storage/gateway.ts` — `computeChanges` sert UN mélange générique/relations :
  une collection suivie répond de sa ferme relationnelle quand elle en a une, sinon du
  moteur générique ; un feed **owner-scoped** (`stock`) ne répond qu'à l'uid de la
  session prouvée ;
- `server/routes/dataRoutes.ts` — 4e paramètre `relational` : les écritures
  (PUT/DELETE/batch/replace) et lectures (get/empty/where/changes) passent par la ferme
  quand la collection est migrée. **Tous les gardes existants restent en amont**
  (identité U2/U3, `writable`, politique sensible R-2' — la fail-closed step-up par
  défaut non montée reste 403).

Choix appliqués (arbitrages A1/A2 de la conception) : les noms localisés restent des
**colonnes** de la ligne ; les régions d'un pays sont des **lignes filles** (JSON
interdit), remplacées en bloc dans la transaction d'écriture du pays, supprimées en
CASCADE avec lui.

## 5. Raccord Stock (audit + intégration)

**Audit effectué** (lecture du port, de l'adaptateur, des contraintes 001/002, des
routes) : les mutations du socle sont déjà transactionnelles avec gardes `FOR UPDATE`,
quotas/validations inchangés, propriétaire issu de la session (SOC-9), erreur traduite
par contrainte nommée. **Incohérence structurelle confirmée** : les FK de
`stock_entries` visent les **coquilles** 001 (`ingredients`/`units` PK seules), seedées
uniquement depuis le cœur, jamais synchrones avec le catalogue publié — le pont est
traité à la cible (L2 : re-ciblage des FK vers les vraies tables), pas masqué ici.

**Intégration (cette lot)** : `stockRepository.put` (mise à jour et insertion) et
`delete` publient dans le journal commun **dans leur propre transaction** :

- PUT — un changement réel écrit `sync_changes(collection='stock', scope=uid,
doc_id='uid:ing')` ; un PUT **sans effet** (no-op T-5) ne publie **rien** ;
- DELETE — la ligne disparue publie un **tombstone** ; supprimer une entrée déjà
  absente ne publie rien (idempotence, pas un changement) ;
- un PUT dont la FK échoue **ne publie jamais** (l'annulation couvre le journal — testé).

La lecture passe par `stockSyncSource` (`OwnerScopedFeed`, nom `stock`) : filtrage par
`scope = uid`, visiteur/étranger = page vide, forme documentaire
`{ id: ingredient_id, ingredient_id, quantity, unit_id, created_at, updated_at,
revision }`, tombstone `{ id, deleted, revision }`. Aucune écriture générique n'existe
pour `stock` (le socle REST reste la seule voie d'écriture) — pas de journal Stock
distinct, pas de second protocole : **le même** `/api/data/changes`, la même forme de
curseur, des politiques de conflit plus tard par agrégat (A9).

## 6. Contrats A9 préparés (hors implémentation)

- clé d'idempotence **persistante** côté client (outbox futur), à créer côté serveur
  dans S3 (table `api_idempotency`, UNIQUE(key), résultat mémo — atomique avec la
  mutation) ;
- les PUT de socle/état-final sont naturellement rejouables ; les commandes
  **non rejouables** (publication, validation) ne seront **pas** dans l'outbox du MVP ;
- l'isolation d'outbox par uid s'appuie sur le même scope que le journal (mécanique
  identique, déjà testée côté serveur).

## 7. Tests

Nouvelles suites (base MySQL jetable, une DB par fichier, zéro skip) :

| Suite                                                            | Couverture                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/infrastructure/mysql/syncChanges.test.ts` (6)            | révisions consécutives sous verrou, annulation intégrale, **3 écrivains concurrents** (invariants indépendants du gagnant du verrou : largeurs propres, union continue, compteur), pagination + reprise composite, purge de rétention, **purge par scope (hygiène fixtures, compteur jamais abaissé)** |
| `server/infrastructure/mysql/referentialRepository.test.ts` (10) | aller-retour document (colonnes), FK parent inconnu = 400, RESTRICT parent avec enfants, tombstone exact, coalescence d'écritures rapides, reprise de curseur, pays+régions, registre langues, ids() pour replace, registre usine                                                                      |
| `server/infrastructure/mysql/stockSyncSource.test.ts` (4)        | publication dans la même transaction, isolement propriétaire (visiteur, autre uid), no-op silencieux, FK-failed = rien publié, tombstone de DELETE + reprise stricte, delete absent silencieux                                                                                                         |
| `server/routes/dataRoutes.relational.test.ts` (6)                | feed public visiteur, 403 avant toute écriture relationnelle, pas d'injection de step-up, révision journalisée servie par le feed, tombstone via DELETE,                                                                                                                                               |

Résultats développement : `26 passed` (4 nouvelles suites) ; régression ciblée :
`dataRoutes.test`, `migrations.test`, `stockRepository.test`, `gateway.test`,
`stockRoutes(.e2e-mysql).test`, `app.test` — verts.

## 7 bis. Corrections de recette (post-GO, preuves incluses)

1. **Verrou de runner de migrations rendu par base** (`migrations.ts`) : le verrou
   `GET_LOCK` global sérialisait tous les workers de la campagne (bases jetables
   confondues) dès que l'app + 4 suites appellent `runMigrations` — attente > 30 s
   observée (campagnes intermittentes à 1–3 échecs vécues avant correction). Le verrou
   vise désormais `DATABASE()` :
   deux runners sur la MÊME base sérialisent toujours ; deux bases jetables parallèles
   ne se bloquent plus.
2. **Test de concurrence respecifié** : il supposait implicitement que la transaction
   A gagne la course au verrou (l'ordre de création des Promises ≠ ordre d'obtention du
   verrou). Les invariants réels — largeur de chaque range = taille de sa propre
   écriture, union continue `before+1 .. before+N`, compteur aiguillé sur la fin — sont
   désormais assertés indépendamment du gagnant (4 exécutions consécutives vertes).
3. **Hygiène du journal sur la base configurée** : le journal est append-only, or les
   deux suites qui écrivent le socle stock sur la base partagée (`stockRepository.test`,
   `stockRoutes.e2e-mysql.test`) y laissaient leurs lignes de fixtures (constat initial :
   342 lignes / 16 scopes, l'apparition de compteurs de campagnes successives). Nouveau
   helper `purgeSyncJournalScopes` (cadre test explicite, documenté dans le module),
   branché dans les deux afterAll avec assertion d'absence de résidu journal
   (`scope LIKE 'u-e2e-stock-%' OR scope LIKE 'u-mx%'`). Purge one-shot du stock résiduel
   pré-existant via le même helper : 16 scopes purgés, 0 ligne restante, **compteur
   jamais abaissé** (abaisser = ré-éditer une révision peut-être déjà consommée =
   régression de curseur). Vérifié après campagnes : `sync_changes = 0`, compteur
   intact, zéro base jetable restante.
4. **Recette émulateur** : la lane émulateur exige aussi `FIREBASE_PROJECT_ID` dans
   l'environnement de test — sinon les 25 tests Firestore restent skippés même sous
   `firebase emulators:exec` (contrat zéro-skip ignoré silencieusement).

Recette finale : campagne standard ×2 consécutives **1646/1646 verts** (29 skips = lane
émulateur documentée) ; recette émulateur **170 fichiers / 1675 tests, zéro skip, zéro
échec** ; tsc verts ; oxlint 0 erreur (1 warning pré-existant hors L1,
`src/features/recipes/hooks.ts`, hors périmètre L1) ; Prettier verts.

## 8. Mesures (dev, indications)

Écriture référence : put catégorie = 1 txn (state lock + 1 insert métier + 1 insert
journal) ≈ 4 statements ; feed à jour ≈ 2 selects (état + page journal) sur tables
minuscules ; lecture contenu par IN groupé (≤ 300 ids). Pas de surcoût ajouté aux
chemins documentaires existants. Les baselines M2-a restent la référence anti-régression
du moteur générique (inchangé pour ses collections).

## 9. Domaines restant documentaires (inventaire post-L1)

`recipes`, `ingredients`, `units`, `unit_dimensions`, `ingredient_units`,
`recipe_translations`, `recipe_step_translations`, `ingredient_translations`,
`category_translations`, `unit_translations`, `region_translations`,
`recipes_workspace`, `ingredients_workspace`, `recipes_versions`,
`ingredients_versions`, `matching_scenarios`, `matching_settings*`,
`review_settings*`, `themes`, `admins`, `settings`, `kitchen`, `kitchen_history`,
`kitchen_history_index`, `migration_*` (gels au cutover), `unit_aliases` (légué),
`users`/`auth`/`email_index` (dortoirs, retrait au cutover).

## 10. Dettes et risques résiduels

- FKs du socle stock toujours sur les coquilles 001 → **L2** obligatoire avant toute
  mise en prod réelle du stock avec nouveau référentiel relationnel ;
- le runner de migrations est appelé au démarrage du serveur MySQL (défense
  `GET_LOCK` + once-per-id) — à évaluer : l'appel reste opportuniste (le CLI
  `db:migrate` reste maître en production) ;
- `findWhere` relationnel lit toute la collection (tables minuscules — acceptable,
  sans index dynamique) ;
- purge de journal non branchée à un scheduler : opération opérateur à cadrer (L7/L8).

## 11. Recommandations L2

1. référentiel **units/dimensions** + `ingredient_units`/`aliases` (le preset cible) ;
2. re-ciblage des FK de `stock_entries` vers les nouvelles tables puis retrait des
   coquilles 001 ;
3. `ingredients` (le domaine le plus couplé au stock et à la cuisine) ;
4. dans chaque lot : écriture → journal dans la même txn (déjà posé), tests de
   concurrent de curseur (pattern `syncChanges.test`), campagne zéro-skip.
