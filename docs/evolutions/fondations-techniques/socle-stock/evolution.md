# Socle Stock (référentiel MySQL, état courant)

> Ids : SOC-1 · Famille : fondations-techniques · Statut : **implémenté (Étape B) — non commité,
> en attente de son GO** ; environnement local : MySQL 8.4 dans le conteneur `dev-mysql` (WSL
> `Ubuntu-24.04-projets`), joignable sur `127.0.0.1:3306/recipe_project` ; migrations 001/002
> **appliquées sur le MySQL réel** (journal : 2 entrées) ; port `StockRepository` + adaptateurs
> (MySQL, mémoire) + routes `/api/stock` **écrits** ; campagnes : adaptateur MySQL réel **10/10**,
> contrat HTTP **16/16**, migrations gated **2/2**, suite complète **1 418 tests / 0 échec**,
> typecheck **0 erreur**, lint **0 erreur** · Règle de lecture : ce document est **autonome** —
> il contient l'intégralité de la conception du socle ; aucun échange antérieur n'est requis
> pour le comprendre.

## 1. Objectifs et périmètre du socle Stock

Le socle Stock est la première reconstruction native du projet sur MySQL. Il fournit la
persistance relationnelle de **l'état courant du stock d'un compte** : ce que l'utilisateur
possède, ingrédient par ingrédient, avec une quantité connue ou une présence déclarée seule.

**Dans le périmètre** :

- tables MySQL de l'état courant du stock (une ligne par utilisateur et ingrédient) ;
- API HTTP de consultation et de modification (`/api/stock`) ;
- détermination du propriétaire exclusivement par authentification ;
- horodatage serveur (`created_at`, `updated_at`) ;
- matérialisation MySQL minimale des référentiels requis (utilisateurs, ingrédients, unités)
  pour garantir l'intégrité référentielle ;
- architecture ports/adapters respectant la structure existante du dépôt.

**Hors périmètre (chantiers distincts)** :

- la synchronisation hors ligne et multi-appareils (§ 10 — frontière explicite) ;
- l'historique des mouvements de stock (n'existe pas dans ce modèle) ;
- toute interface utilisateur (le client adapte sa consommation des endpoints au moment du
  rebranchement, chantier d'intégration séparé) ;
- la gestion commerciale du catalogue, le backoffice, l'i18n (chantiers propres).

## 2. État des lieux technique (revue du dépôt, lecture seule)

Fichiers et mécanismes consultés pour cette revue (références exactes) :

| Domaine          | Référence                                                                                                               | Constat                                                                                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stock actuel     | `src/core/kitchen/entries.ts`, `src/application/kitchen/KitchenStore.ts`, `server/routes/kitchenRoutes.ts`              | Le stock actuel vit dans la section `stock` du document `kitchen/{uid}` sous forme d'**enveloppes HLC** (versions par entrée, tombstones) ; routes `/api/kitchen` (PUT sections) ; caps `STOCK_LIMITS` (600 entrées, 2 000 tombstones, quantité ≤ 1 000 000) |
| Authentification | `server/auth/sessions.ts`, `server/auth/users.ts`, `src/infrastructure/http/userSession.ts`                             | Sessions = tokens **HMAC stateless** signés serveur (aucune Firebase Auth) ; le sujet du token est l'uid ; invités (`guest:…`) exclus de la synchronisation                                                                                                  |
| Référentiels     | `server/storage/collections.ts` (`users`, `ingredients`, `units`, `unit_dimensions`, `ingredient_units`)                | Référentiels stockés comme **documents Firestore** via le contrat `DataStore` ; aucun référentiel MySQL ; ingrédient = document avec champs localisés embarqués (`name_fr`…) ; registre d'unités en forme cible (ids `UNT_…`, dimension, facteur)            |
| Persistance      | `server/storage/types.ts` (contrat `DataStore`), `firestoreStore.ts`, `sqlStore.ts` (SQLite), `server/firebaseAdmin.ts` | Un seul contrat provider-agnostique ; Firestore provider actif ; `knex` présent dans les dépendances, **aucun driver MySQL, aucun runner de migrations, aucune connexion MySQL**                                                                             |
| Architecture     | `src/app/container.ts`, `server/app.ts`, `CLAUDE.md` (architecture hexagonale)                                          | `src/core` pur → `src/application` (ports/stores) → `src/infrastructure` (adapters) ; composition dans `container.ts` et `server/app.ts` ; le SDK et la base sont confinés à l'infrastructure (garde `server/firebaseSdkGuard.test.ts`)                      |
| Conventions API  | `server/routes/kitchenRoutes.ts`, `server/routes/dataRoutes.ts`                                                         | Réponses JSON `{ ok, … }` ; erreurs `{ ok:false, error:'code' }` (`invalid-credentials` 401, `invalid-input` 400, `not-found` 404, `storage_unavailable` 503, `protocol-version-unsupported` 409) ; rate-limit par route (`express-rate-limit`)              |
| Matching         | `src/core/matching/quantitative.ts`, `src/core/kitchen/availability.ts`                                                 | Le moteur s'exécute **côté client** et reçoit le stock injecté comme contexte (`EngineStockEntry { ingredient_id, quantity, unit }`) — aucun couplage serveur                                                                                                |
| Tests            | `vite.config.ts` (lanes `emulator` / `unit`), `server/storage/contract.ts`                                              | Deux lanes vitest ; harnais de contrat générique `describeDataStore` ; aucune suite MySQL                                                                                                                                                                    |

### Matrice conception validée / existant / écarts

| Dimension            | Conception validée (socle)                                                                                                       | Existant                                                                        | Écart / adaptation                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Modèle d'état        | État courant uniquement ; absence de ligne = ingrédient absent                                                                   | Enveloppes HLC avec tombstones et versions                                      | **Remplacement** : le socle ne réutilise ni enveloppes ni tombstones ni caps ; ces mécanismes relèvent du chantier Synchronisation             |
| Identité d'une ligne | `(user_id, ingredient_id)` — une ligne par utilisateur et ingrédient                                                             | Enveloppe clé par id d'entrée dérivé `st_<ingrédient>`                          | Aligné dans l'esprit (couple unique) ; l'id dérivé disparaît du modèle serveur                                                                 |
| Champs               | `user_id`, `ingredient_id`, `quantity` NULLable, `unit_id` NULLable, `created_at`, `updated_at`                                  | `StockEntry` étendu (`origin`, `note`, `permanent`, `exhausted_at`, `added_at`) | Le socle retient le noyau validé ; les champs de contenu étendus ne sont **pas** dans le socle                                                 |
| API                  | `GET /api/stock`, `GET /api/stock/:ingredientId`, `PUT /api/stock/:ingredientId` (état final), `DELETE /api/stock/:ingredientId` | `PUT /api/kitchen` (sections du document cuisine)                               | Nouveau module de routes ; le document `kitchen` continue de servir les autres sections (favoris, menu, listes) jusqu'à leurs reconstructions  |
| Horodatage           | `created_at`/`updated_at` **générés côté serveur** ; aucun timestamp client                                                      | Versions HLC horodatées par le **client**                                       | Frontière nette : aucun timestamp client n'arbitre quoi que ce soit dans le socle                                                              |
| Synchronisation      | Hors socle (chantier transversal distinct)                                                                                       | `KitchenSync` (push/pull du document cuisine, fusion HLC)                       | Le socle n'embarque ni `device_id`, ni `client_timestamp`, ni convergence, ni journal, ni arbitrage de conflits                                |
| Référentiels         | Réutilisation des référentiels utilisateurs, ingrédients, unités                                                                 | Référentiels en documents Firestore, inexistants en MySQL                       | **Écart majeur** : matérialisation MySQL minimale requise avant FK (§ 11, T-1)                                                                 |
| Validations métier   | Quantité strictement positive, unité obligatoire avec quantité, zéro et négatif interdits                                        | `checkStockEntryStructure` / `validateStockEntry` (core)                        | **Réutilisables** : les règles structurelles du core restent la source unique ; les caps et règles registre-étendues ne sont pas dans le socle |
| Erreurs API          | Codes applicatifs stables, corps `{ ok:false, error:'code' }`                                                                    | Conventions existantes                                                          | **Réutilisables** telles quelles                                                                                                               |
| Tests                | Suites MySQL réelles (dépôt, isolation, sémantique)                                                                              | Suites Firestore (lane `emulator`) + SQLite                                     | Nouvelle suite MySQL ; la lane Firestore n'est pas alimentée par le socle                                                                      |
| Matching             | Stock injecté au moteur côté client                                                                                              | Injection déjà en place                                                         | **Compatible** sans changement du moteur                                                                                                       |

## 3. Décisions fonctionnelles validées

Ces décisions font foi ; elles ne sont pas réouvertes par l'implémentation :

| Id     | Décision                                                                                                                                                                                            | Statut  |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| SOC-1  | MySQL base de référence cible ; pas de double-write                                                                                                                                                 | Validée |
| SOC-2  | Stockage de l'état courant uniquement ; une ligne par utilisateur et ingrédient                                                                                                                     | Validée |
| SOC-3  | Clé primaire composite `(user_id, ingredient_id)`                                                                                                                                                   | Validée |
| SOC-4  | Pas d'historique ni de mouvements de stock ; pas de distinction frigo/placard                                                                                                                       | Validée |
| SOC-5  | Absence de ligne = ingrédient absent du stock                                                                                                                                                       | Validée |
| SOC-6  | Ligne sans quantité (et sans unité) = présence déclarée, quantité inconnue                                                                                                                          | Validée |
| SOC-7  | Quantité connue strictement positive, avec unité obligatoire ; quantité zéro et quantités négatives interdites                                                                                      | Validée |
| SOC-8  | API : `GET /api/stock`, `GET /api/stock/:ingredientId`, `PUT /api/stock/:ingredientId`, `DELETE /api/stock/:ingredientId` ; le PUT définit l'état final, sans addition ni soustraction              | Validée |
| SOC-9  | L'utilisateur propriétaire est déterminé exclusivement par l'authentification                                                                                                                       | Validée |
| SOC-10 | `created_at` et `updated_at` générés côté serveur ; aucun timestamp client utilisé pour arbitrer                                                                                                    | Validée |
| SOC-11 | La synchronisation offline / multi-appareils est un chantier transversal distinct ; le socle n'embarque ni `device_id`, ni `client_timestamp`, ni convergence, ni journal, ni arbitrage de conflits | Validée |
| SOC-12 | Architecture : ports/adapters existants respectés ; aucune logique métier ni SQL hors infrastructure                                                                                                | Validée |

## 4. Diagramme relationnel MySQL

```
users                    ingredients                       units
─────────────────        ─────────────────────             ─────────────────────
user_id VARCHAR(64) PK   ingredient_id VARCHAR(64) PK      unit_id VARCHAR(24) PK
… (matérialisation       … (matérialisation minimale,      … (matérialisation minimale,
   minimale, T-1)           T-1)                              T-1)
        │                        │                                  │
        │ 1                    N │ 1                              N │
        └──────────▶ stock_entries ◀──────────────────────────────────┘
                     ────────────────────────────────────────
                     user_id      VARCHAR(64)  PK₁ NN  FK→users        (RESTRICT)
                     ingredient_id VARCHAR(64) PK₂ NN  FK→ingredients   (RESTRICT)
                     quantity     DECIMAL      NULL      CHECK quantity > 0
                     unit_id      VARCHAR(24)  NULL      FK→units        (RESTRICT)
                     created_at   TIMESTAMP    NN  (serveur)
                     updated_at   TIMESTAMP    NN  (serveur)
                     CHECK (quantity IS NULL ⇔ unit_id IS NULL)
                     PRIMARY KEY (user_id, ingredient_id)
```

Règle de suppression : `RESTRICT` sur `ingredient_id` et `unit_id` — un ingrédient ou une unité
présent dans au moins un stock ne peut pas être supprimé sans décision explicite de purge du
stock concerné. La règle de suppression d'un **compte** (cascade vs blocage) est un point ouvert
(§ 12, T-8) — aucune suppression de compte n'existe dans le socle.

## 5. Dictionnaire complet des données

Table `stock_entries` (nom proposé ; conventions exactes confirmées à l'implémentation, T-2) :

| Colonne         | Type proposé  | Null | Signification métier                                                                                    | Règles                                                                                                   |
| --------------- | ------------- | ---- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `user_id`       | VARCHAR(64)   | NN   | Identifiant du compte propriétaire (= sujet de la session authentifiée)                                 | PK₁ ; FK → `users(user_id)` RESTRICT ; jamais modifié                                                    |
| `ingredient_id` | VARCHAR(64)   | NN   | Identifiant technique de l'ingrédient dans le référentiel                                               | PK₂ ; FK → `ingredients(ingredient_id)` RESTRICT ; jamais modifié                                        |
| `quantity`      | DECIMAL(14,4) | NULL | Quantité connue que l'utilisateur possède                                                               | Absente = présence déclarée (SOC-6) ; jamais 0, jamais négative (SOC-7) ; borne haute : point ouvert T-3 |
| `unit_id`       | VARCHAR(24)   | NULL | Identifiant de l'unité dans le registre central — requise **si et seulement si** `quantity` est présent | FK → `units(unit_id)` RESTRICT ; CHECK présence ⇔ quantité                                               |
| `created_at`    | TIMESTAMP     | NN   | Instant de création de la ligne (serveur, UTC)                                                          | Écrit une seule fois, jamais modifié (§ 9)                                                               |
| `updated_at`    | TIMESTAMP     | NN   | Instant de la dernière modification acceptée (serveur, UTC)                                             | Régénéré à chaque modification **réelle** (§ 9)                                                          |

Tables référentielles minimales (matérialisation T-1 — colonnes strictement nécessaires au
socle ; leur enrichissement commercial relève des chantiers de reconstruction des référentiels) :

| Table         | Colonnes minimales | Rôle pour le socle                                         |
| ------------- | ------------------ | ---------------------------------------------------------- |
| `users`       | `user_id` PK       | Résolution du propriétaire authentifié ; ancre FK du stock |
| `ingredients` | `ingredient_id` PK | Existence de l'ingrédient (FK du stock)                    |
| `units`       | `unit_id` PK       | Existence de l'unité (FK du stock)                         |

Aucune colonne localisée (`name_fr`…), aucune colonne de synchronisation (`device_id`,
`client_timestamp`, versions) ni aucun marqueur de suppression ne figure dans le socle (§ 10).

## 6. PK, FK, contraintes et index

| Élément                                      | Définition                                                                     | Justification                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| PK                                           | `(user_id, ingredient_id)` (SOC-3)                                             | Identité de la ligne ; unicité du couple ; toute requête est scopée par utilisateur — l'isolation est structurelle |
| FK `user_id` → `users`                       | RESTRICT                                                                       | Un stock appartient toujours à un compte existant                                                                  |
| FK `ingredient_id` → `ingredients`           | RESTRICT                                                                       | Une entrée vise un ingrédient réel ; empêche la suppression d'un ingrédient encore possédé                         |
| FK `unit_id` → `units`                       | RESTRICT                                                                       | Une quantité est exprimée dans une unité réelle du registre ; empêche la suppression d'une unité utilisée          |
| CHECK `quantity > 0`                         | SQL                                                                            | SOC-7 : zéro et négatifs interdits                                                                                 |
| CHECK `(quantity IS NULL ⇔ unit_id IS NULL)` | SQL                                                                            | SOC-6/SOC-7 : une quantité porte toujours son unité ; une présence seule n'en porte pas                            |
| Index                                        | PK (couvre les lectures par utilisateur et la localisation exacte de la ligne) | Les index FK automatiques suffisent ; aucun index additionnel sans requête réelle                                  |

Encodage : `utf8mb4` (identifiants et futurs contenus Unicode). Concurrence : la PK rend
impossible la création concurrente d'un doublon ; deux `PUT` concurrents sur la même ligne
aboutissent à un état final unique (dernière écriture acceptée, timestamps régénérés) — le
modèle « état final » rend cette concurrence bénigne par conception.

## 7. Règles métier — quantité, unité, présence

1. **Présence déclarée** : une ligne sans `quantity` (donc sans `unit_id`) signifie « je
   possède cet ingrédient, quantité inconnue ». C'est un état à part entière, jamais une
   donnée manquante à déduire.
2. **Quantité connue** : strictement positive, obligatoirement accompagnée de son `unit_id`
   (identifiant du registre central, pas un label libre).
3. **Absence** : pas de ligne = l'ingrédient n'est pas dans le stock. Aucune ligne « à zéro »,
   aucune quantité négative.
4. **État final** : le `PUT` décrit l'état désiré complet ; il n'additionne ni ne soustrait
   jamais (SOC-8). Passer d'une quantité connue à une présence seule se fait par un `PUT` sans
   quantité ; la réciproque par un `PUT` avec quantité et unité.
5. **Validations réutilisées du core** : les règles structurelles existantes
   (`checkStockEntryStructure`, `validateStockEntry` — `src/core/kitchen/entries.ts`) restent
   la source unique des règles quantité/unité ; le socle n'en duplique aucune. Les règles
   registry-étendues (caps, catégories E6, équivalences F2) ne font **pas** partie du socle ;
   le moteur de matching les consomme côté client, hors périmètre serveur.

## 8. Contrat API détaillé

Routes montées dans un module dédié (`server/routes/stockRoutes.ts` — placement confirmé à
l'implémentation, T-6), authentification requise sur toutes les routes, rate-limit dédié
(same pattern que `syncLimiter`), réponses JSON selon les conventions existantes.

### 8.1 `GET /api/stock` — l'état courant du stock du compte

```
200 { "ok": true, "entries": [ { "ingredient_id": "ing_tomate", "quantity": null,
        "unit_id": null, "created_at": "...", "updated_at": "..." },
      { "ingredient_id": "ing_citron", "quantity": 3, "unit_id": "UNT_583920174628391047",
        "created_at": "...", "updated_at": "..." } ] }
401 { "ok": false, "error": "invalid-credentials" }   (session absente/invalide ou invité)
503 { "ok": false, "error": "storage_unavailable" }
```

### 8.2 `GET /api/stock/:ingredientId` — une entrée

```
200 { "ok": true, "entry": { "ingredient_id": "ing_tomate", "quantity": null,
       "unit_id": null, "created_at": "...", "updated_at": "..." } }
404 { "ok": false, "error": "not-found" }              (ingrédient absent du stock)
400 { "ok": false, "error": "invalid-input" }          (forme d'identifiant invalide)
```

### 8.3 `PUT /api/stock/:ingredientId` — définit l'état final (création ou remplacement)

Le corps décrit **l'état désiré complet** ; l'absence de `quantity` (ou sa valeur explicite
`null`) signifie présence déclarée. Le PUT crée la ligne si elle n'existe pas, la remplace si
elle existe — jamais d'addition ni de soustraction (SOC-8).

```
# Présence déclarée (l'un ou l'autre corps équivaut)
PUT /api/stock/ing_tomate      { }          |  { "quantity": null, "unit_id": null }
200 { "ok": true, "entry": { "ingredient_id": "ing_tomate", "quantity": null,
       "unit_id": null, "created_at": "...", "updated_at": "..." } }

# Quantité connue
PUT /api/stock/ing_tomate      { "quantity": 3, "unit_id": "UNT_583920174628391047" }
200 { "ok": true, "entry": { … "quantity": 3, "unit_id": "UNT_…" … } }

400 { "ok": false, "error": "invalid-input", "reason": "…" }
     — quantité ≤ 0 ou non numérique ; `unit_id` manquant avec quantité ;
       `unit_id` sans `quantity` ; `unit_id` inconnu du registre ;
       `ingredient_id` inconnu du référentiel (violation FK traduite)
401 / 503 — comme ci-dessus
```

Un `PUT` dont l'état désiré est identique à l'état courant est accepté **sans modification** :
`updated_at` est inchangé (§ 9). La sémantique exacte de ce cas no-op est confirmée à
l'implémentation (T-5).

### 8.4 `DELETE /api/stock/:ingredientId` — retire la ligne

```
204 (pas de corps) — la ligne a été retirée
404 { "ok": false, "error": "not-found" }
```

Statut à retourner pour un ingrédient absent du stock : **204 idempotent** (l'état désiré est
déjà réalisé, cohérent avec SOC-5) ou **404** (convention existante des routes history) —
décision restante T-4, tranchée à l'implémentation.

## 9. Authentification, propriété et horodatage

- **Propriétaire** : le sujet (`uid`) de la session authentifiée — token HMAC signé serveur
  (`server/auth/sessions.ts`), en-tête d'authentification existant du client
  (`src/infrastructure/http/userSession.ts`). Aucune donnée du corps ne peut désigner un
  propriétaire (SOC-9). Les invités (`guest:…`) sont refusés (401) : leur stock reste local.
- **Isolation** : toute requête est scopée par le `uid` authentifié ; un compte ne peut ni
  lire ni écrire la ligne d'un autre (tests dédiés à l'implémentation).
- **Horodatage (SOC-10)** :
  - `created_at` : instant UTC serveur à la création de la ligne ; jamais réécrit ;
  - `updated_at` : instant UTC serveur à chaque **modification réelle** acceptée (contenu
    différent de l'état courant) ; un `PUT` sans effet ne le régénère pas ;
  - aucun timestamp client ne circule ni n'arbitre quoi que ce soit ;
  - consistance de suppression/création : un `PUT` après un `DELETE` recrée une ligne avec un
    nouveau `created_at` (état courant, pas d'historique).

## 10. Frontière explicite Stock ⇄ Synchronisation

Le socle Stock et la synchronisation sont **deux chantiers séparés** (SOC-11). Le socle :

- ne contient **aucun** champ de synchronisation : pas de `device_id`, pas de
  `client_timestamp`, pas de colonne de version, pas de journal ;
- ne contient **aucun** mécanisme de convergence ni d'arbitrage de conflits spécifique ;
- ne définit **aucun** protocole de réplication ni de réconciliation.

La stratégie de synchronisation sera conçue séparément ; elle devra satisfaire le besoin hors
ligne et multi-appareils **sans remettre en cause la simplicité du modèle Stock** (état
courant, état final, timestamps serveur). Les conséquences documentées de cette frontière :

- le `DELETE` du socle est une suppression physique de l'état courant ; la façon dont une
  suppression se propage aux appareils est un sujet du chantier Synchronisation ;
- les timestamps serveur ne sont pas des versions de synchronisation ; le chantier Synchronisation
  définira ses propres mécanismes s'il en faut.

## 11. Dépendances aux référentiels existants

| Référentiel  | État actuel                                                                                    | Ce dont le socle a besoin                                                                      | Adaptation                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Utilisateurs | Documents Firestore (`users/{uid}`) via `DataStore`                                            | Table `users` MySQL (au minimum la PK `user_id`) pour la FK                                    | Matérialisation MySQL minimale (T-1) ; la reconstruction complète des comptes reste un chantier propre                   |
| Ingrédients  | Documents Firestore (`ingredients`, champs localisés embarqués)                                | Table `ingredients` MySQL (PK `ingredient_id`) pour la FK + validation d'existence             | idem ; les noms localisés relèvent de la convention i18n du projet — la matérialisation ne doit pas créer de dette (T-7) |
| Unités       | Registre cible (`units`, ids `UNT_…`, dimension, facteur)                                      | Table `units` MySQL (PK `unit_id`) pour la FK + validation d'existence                         | idem ; le socle stocke l'**identifiant** de registre, jamais un label                                                    |
| Matching     | Moteur client, stock injecté en contexte                                                       | Rien côté serveur                                                                              | Compatible sans changement (`EngineStockEntry` reçoit `ingredient_id` / `quantity` / `unit`)                             |
| Architecture | Ports/adapters existants (`src/application/ports.ts`, `src/app/container.ts`, `server/app.ts`) | Un port `StockRepository` + adaptateur MySQL dans `src/infrastructure`/`server/infrastructure` | Respect strict : SQL et driver confinés à l'infrastructure ; routes sans SQL ; core inchangé                             |

## 12. Points techniques restant à confirmer (à l'implémentation)

| Id  | Point                                                                                                                               | Recommandation                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T-1 | Matérialisation MySQL minimale des trois référentiels (schéma + source des données)                                                 | Tables minimales définitives (PK seules + colonnes d'état réellement nécessaires) ; source des données : GO distinct (aucune écriture de données dans la revue)                                                                                                                                                                                                                                   |
| T-2 | Types et conventions exacts (tailles VARCHAR, précision DECIMAL, précision TIMESTAMP, collation)                                    | Confronter aux référentiels existants au moment de l'implémentation ; `utf8mb4`                                                                                                                                                                                                                                                                                                                   |
| T-3 | Borne haute de la quantité                                                                                                          | **Tranché (GO implémentation)** : `STOCK_LIMITS.quantity` (1 000 000) réutilisée comme garde d'anti-abuse applicative, après vérification du core                                                                                                                                                                                                                                                 |
| T-4 | Statut de `DELETE` sur ligne absente : 204 idempotent vs 404                                                                        | **Tranché (GO implémentation)** : 204, y compris si la ligne est absente                                                                                                                                                                                                                                                                                                                          |
| T-5 | Sémantique exacte du `PUT` no-op (état identique)                                                                                   | **Tranché (GO implémentation)** : accepté sans mutation, `updated_at` conservé                                                                                                                                                                                                                                                                                                                    |
| T-6 | Outillage MySQL : driver (`mysql2`), runner de migrations, configuration de connexion (variables d'environnement, jamais commitées) | **Écrit et installé** : `server/infrastructure/mysql/` (connexion, runner journalisé, classification d'erreurs + contrat de rejeu, conventions de transactions, CLI `db:migrate` chargeant `.env` sans afficher de secret, section `.env.example`, test gated) ; les exécutions réelles (migration, rejeu, échec, test) restent bloquées par la couche d'autorisation — voir l'état des contrôles |
| T-7 | Traitement i18n des référentiels lors de leur matérialisation                                                                       | Suivre la convention i18n du projet (pas de colonnes localisées en dette) — hors périmètre du socle, contrainte sur T-1                                                                                                                                                                                                                                                                           |
| T-8 | Règle de suppression d'un compte (cascade du stock vs blocage)                                                                      | Point ouvert ; aucune suppression de compte dans le socle                                                                                                                                                                                                                                                                                                                                         |
| T-9 | Rebranchement du client (écran frigo) sur `/api/stock`                                                                              | Chantier d'intégration séparé, après le socle serveur ; le comportement hors ligne relève du chantier Synchronisation                                                                                                                                                                                                                                                                             |

## 12 bis. Conventions MySQL (Étape A — tranchées et implémentées)

| Convention        | Décision                                                                                                                                                                                                                                                                                                                                                                 | Où                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Connexion         | Variables d'environnement `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` (défauts 127.0.0.1:3306) ; variable manquante = erreur de démarrage explicite, jamais de repli silencieux ; **aucun Docker** — serveur MySQL local existant                                                                                                                                           | `server/infrastructure/mysql/connection.ts`, `.env.example`           |
| Driver            | `mysql2` via `knex` — le seul endroit du projet qui connaît le driver                                                                                                                                                                                                                                                                                                    | `connection.ts`                                                       |
| Horodatage        | Colonnes `DATETIME(3)` **UTC** (jamais `TIMESTAMP`, limité à 2038) ; connexion épinglée sur `Z` ; lecture/écriture UTC sur toute plateforme                                                                                                                                                                                                                              | `connection.ts` (typeCast)                                            |
| Encodage          | `utf8mb4`                                                                                                                                                                                                                                                                                                                                                                | `connection.ts`                                                       |
| Transactions      | `runInTransaction` (port `TransactionScope`) — isolation **READ COMMITTED** explicite (le défaut REPEATABLE READ n'est pas utilisé) ; les écritures mono-instruction s'appuient sur l'atomicité implicite du moteur ; le corps d'une transaction ne fait aucune E/S extérieure                                                                                           | `server/infrastructure/mysql/transactions.ts`                         |
| Erreurs SQL       | Classification unique : 1062 → `unique-conflict` ; 1452 → `unknown-referenced-row` (traduit par l'appelant en `unknown-ingredient`/`unknown-unit`/…) ; 1451 → `referenced-row-locked` ; 1213/1205 → `contention` (rejeux ≤ 3, budget partagé avec la couche stockage) ; accès/dépôt → `storage-unavailable` ; le domaine et les routes ne voient jamais une erreur brute | `server/infrastructure/mysql/errors.ts`                               |
| Migrations        | Runner journalisé (`schema_migrations` : id + instant UTC) ; migrations ordonnées, id uniques stables, ré-exécution idempotente ; DDL MySQL = commit implicite ⇒ chaque migration est écrite ré-exécutable après échec ; l'entrée du journal n'est écrite qu'après succès                                                                                                | `server/infrastructure/mysql/migrations.ts`, CLI `npm run db:migrate` |
| Déclencheurs/vues | Aucun trigger, aucune vue : aucune justification démontrée (invariants : SQL exprimable = contrainte déclarative, sinon validation applicative sous verrous — règle de la revue 5)                                                                                                                                                                                       | —                                                                     |

### État des contrôles de l'Étape A (statuts réels, échelle à 5 dimensions)

| Contrôle                                               | Statut                                                                                                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Driver `mysql2` installé (3.26.1), lockfile mis à jour | **Exécuté**                                                                                                                                                                                                         |
| Typecheck complet (`npm run typecheck`)                | **Exécuté — 0 erreur sur l'arbre complet** (03/12/2026, après nettoyage : temporaires supprimés, outils de campagne F1 archivés dans `stock-entrees-sync/preuves/outils/`, exclus du typecheck par `tsconfig.json`) |
| Migration minimale exécutée (`npm run db:migrate`)     | **Non exécuté** — refusé par la couche d'autorisation de l'environnement (bloque l'exécution des migrations) ; le CLI charge `.env` sans jamais afficher de secret                                                  |
| Réexécution idempotente                                | **Non exécuté** (même blocage) — couvert par le test gated                                                                                                                                                          |
| Comportement après échec                               | **Non exécuté en réel** — couvert par le test gated ajouté (« a FAILED migration is retried on the next run » : échec avant tout DDL, le journal n'enregistre rien)                                                 |
| Test gated sur MySQL local                             | **Non exécuté** (prérequis `.env` MySQL absent) — **skip propre vérifié** (2/2 tests sautés sans environnement) ; exécution réelle dès les variables `MYSQL_*` fournies                                             |
| Aucun seed/import                                      | **Vérifié par lecture du code** : le runner et les tests n'écrivent que `schema_migrations` ; `MIGRATIONS` est vide à ce stade                                                                                      |

Limites et risques identifiés : (1) la validation réelle de connexion/Transactions reste pendante
— elle ne remet pas en cause le code mais elle n'est pas une preuve avant exécution ; le seul
prérequis manquant est l'ajout des variables `MYSQL_*` au `.env` local ; (2) le statut contractuel
des identifiants d'ingrédient est réglé (arbitrage option A, § 12 ter h) ; (3) la dette
`format:check` sur les documents historiques (CLAUDE.md, `evolution.md` consolidés, roadmap —
dette DT-03 antérieure) subsiste, distincte du socle et soumise à arbitrage.

Les migrations du socle proprement dites (schéma `stock_entries` + référentiels) arrivent avec
l'Étape B : **le modèle cible MySQL des référentiels utilisateurs, ingrédients et unités doit
d'abord être arbitré par le chef avant la création des FK** (voir § 12 ter).

> Demande du chef : préciser le propriétaire métier, la PK technique définitive attendue, la
> stabilité des identifiants existants, la compatibilité des FK, la stratégie de matérialisation
> progressive et les dépendances aux chantiers de reconstruction. **Ne pas traiter `ing_<slug>`
> comme identifiant définitif sans démonstration.**

### a. Propriétaire métier et PK technique définitive attendue

| Référentiel   | Propriétaire métier (chantier de reconstruction)   | PK technique                              | Statut contractuel de la PK                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`       | Comptes (lot Comptes)                              | `user_id` = `uid` du compte               | **Contractuelle et stable** : généré à la création (`u-<base36(ts)>-<base36(rand)>`, ≈ 22 car.), jamais régénéré, référencé par les sessions HMAC et le profil ; un uid est immuable                                                              |
| `ingredients` | Catalogue (lot Catalogue)                          | `ingredient_id`                           | **NON contractuelle à ce jour** — voir c. ci-dessous                                                                                                                                                                                              |
| `units`       | Registre central d'unités (lot F2-L2, forme cible) | `unit_id` = `UNT_<20 chiffres>` (24 car.) | **Contractuelle et stable** : cadre centralisé validé du chef (26/11) — `PREFIX_<20 chiffres>` via `createEntityId`, jamais séquentiel, stocké en chaîne, unicité garantie par la base ; préfixe `ING_` réservé pour les ingrédients (même cadre) |

### b. Stabilité des identifiants existants

- La **valeur** de l'id d'un document existant est stable (les ids de documents ne sont jamais
  réécrits ; l'atelier conserve les ids à l'édition). Ce qui n'est **pas** garanti pour les
  ingrédients, c'est le **schéma** d'identifiant (voir c.) — donc la pérennité du format, pas
  l'identité de chaque ligne.
- `uid` et `UNT_…` : schéma et valeurs stables — une FK peut s'y lier sans risque identifié.

### c. Le cas `ingredient_id` — constat démontré, pas une supposition

Trois familles cohabitent aujourd'hui (preuve : `src/core/shared/entityId.ts`, `seed/initialIngredients.ts`,
`CatalogAdmin`) :

1. `ing_<slug>` — les 118 ingrédients du seed (≤ 21 car.) ;
2. `custom_ing_<ts36>_<rand>` — ingrédients créés en backoffice via `createId('custom_ing')`
   (**autre schéma**, non contractualisé) ;
3. `ING_` — préfixe **réservé** par le cadre centralisé des identifiants : la migration des
   identifiants d'ingrédients/recettes est une **décision séparée, non prise** (commentaire
   explicite du cadre : « the migration of the ingredient/recipe identifiers is a separate
   decision (F2 keeps them untouched) »).

Conclusion : `ing_<slug>` n'est **pas** un identifiant technique définitif ; le statut de la
PK d'ingrédient est **ouvert** (unification possible vers `ING_<20 chiffres>`). C'est exactement
l'arbitrage demandé par le chef.

### d. Options pour la FK du socle vers `ingredients`

| Option              | Description                                                            | Conséquences                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (recommandée)** | FK sur les valeurs actuelles de `ingredient_id`, colonne `VARCHAR(64)` | La FK lie des **valeurs stables par ligne** ; si l'unification vers `ING_…` un jour a lieu, la migration devra être **FK-consciente** : réécriture de `stock_entries.ingredient_id` dans la même opération que le référentiel, avec table de correspondance persistée (précédent existant dans le projet : `migration_unit_ids`) — le `VARCHAR(64)` accueille déjà `ING_<20 chiffres>` (24 car.), aucune migration de colonne nécessaire |
| B                   | Reporter la FK et valider l'existence applicativement                  | Violle l'exigence d'intégrité garantie par la base — écarté sauf arbitrage contraire                                                                                                                                                                                                                                                                                                                                                     |
| C                   | Adopter `ING_<20 chiffres>` dès maintenant                             | Nécessite d'attribuer de nouveaux ids et une correspondance — un chantier de migration d'identifiants à part entière, hors périmètre du socle, sans GO                                                                                                                                                                                                                                                                                   |

### e. Compatibilité des types et tailles des FK

| FK du socle                                   | Type proposé | Valeurs réelles                                                           | Marge                                                                                                      |
| --------------------------------------------- | ------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `stock_entries.user_id` → `users`             | VARCHAR(64)  | ≈ 22 car. (uid) ; les uids `guest:…` (≈ 38 car.) ne sont jamais persistés | Large (accueille tout schéma futur ≤ 64)                                                                   |
| `stock_entries.ingredient_id` → `ingredients` | VARCHAR(64)  | 21–25 car. aujourd'hui ; `ING_<20 chiffres>` = 24                         | Large (accueille l'unification `ING_`)                                                                     |
| `stock_entries.unit_id` → `units`             | VARCHAR(24)  | 24 car. (`UNT_` + 20 chiffres)                                            | Exacte au cadre contractuel — si le cadre centralisé change, le cadre lui-même change la PK des deux côtés |

### f. Stratégie de matérialisation progressive (sans table à remplacer)

1. **Aujourd'hui (Étape B, après arbitrage)** : trois tables à PK seule — la clé que le socle
   référence, aucun champ métier. Ce sont les **tables définitives** de leur domaine ; leur
   enrichissement se fait par `ADD COLUMN`, jamais par remplacement.
2. **Chaque chantier de reconstruction enrichit sa propre table** : Comptes → `users` (profil,
   credentials liés), Catalogue → `ingredients` (noms via i18n, prix, catégories…), registre →
   `units` (code, dimension, facteur…).
3. **Données** : aucun seed/import sans GO distinct ; tant que les référentiels sont vides, les
   FK refusent les écritures de stock (comportement attendu, traduit `unknown-ingredient` /
   `unknown-unit` / `unknown-user`).
4. **Suppressions** : FK `RESTRICT` du socle — un référentiel référencé par un stock ne peut pas
   être supprimé ; les chemins d'écriture futurs des référentiels devront implémenter ce refus.

### g. Dépendances avec les chantiers de reconstruction

| Chantier          | Ce qu'il apportera au référentiel                                | Ce que le socle lui impose                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Comptes           | Colonnes de profil, `auth` liée, gestion du cycle de compte      | La règle de suppression de compte (T-8, ouverte) devra être arbitrée **avec** la FK du stock (CASCADE vs blocage)                                                                         |
| Catalogue         | Colonnes produit + i18n + catégories + alias (table de relation) | FK RESTRICT : suppression d'un ingrédient possédé refusée (flux à implémenter dans ce lot) ; l'unification éventuelle des ids (`ING_`) doit inclure la mise à jour FK-consciente du stock |
| Registre d'unités | Colonnes du registre cible + traductions                         | FK RESTRICT idem pour les unités                                                                                                                                                          |

**Décision attendue du chef** : valider l'option A (FK sur les valeurs actuelles, migration
FK-consciente documentée pour l'unification future des ids) ou trancher autrement. Aucune
table, aucune FK ne sera créée avant cet arbitrage.

### h. Arbitrage rendu (validé)

**Option A validée** : FK sur les identifiants ingrédients existants ; type `VARCHAR(64)` ;
conservation des identifiants actuels **sans unification immédiate** ; toute future migration
d'identifiants devra être **FK-consciente et atomique** (réécriture du stock dans la même
opération que le référentiel) ; **pas de table de correspondance permanente** sans décision
spécifique (une correspondance temporaire de migration, si elle est un jour nécessaire, relève
du GO de cette migration).

**Distinction à retenir (explicite)** : la **stabilité** des identifiants existants est acquise
au niveau des _valeurs_ — l'id d'un ingrédient existant ne change jamais de lui-même, et le
socle peut s'y lier par FK en toute sécurité. En revanche, il n'existe **aucune convention de
génération définitivement unifiée** pour les _nouveaux_ identifiants d'ingrédients (trois
familles cohabitent, § c, et le préfixe `ING_` du cadre centralisé reste réservé à une décision
séparée). La FK du socle se fie donc à la stabilité des valeurs, pas à une convention de
schéma ; c'est précisément pourquoi la migration future d'identifiants devra être FK-consciente.

## 13. Critères de validation de la future implémentation

1. **Tests repository sur MySQL réel** : CRUD complet (création par PUT, remplacement, retour
   présence seule, suppression) ; unicité du couple ; FK effectives (ingrédient/unité inconnus
   refusés) ; timestamps (création, modification réelle, no-op) ; comportement concurrent de
   base (PUT simultanés → état final unique).
2. **Tests d'isolation/propriété** : accès croisé refusé (un compte ne lit ni n'écrit le stock
   d'un autre) ; invité refusé (401) ; aucune route ne lit un propriétaire dans le corps.
3. **Tests du contrat HTTP** : les quatre routes, payloads d'exemple (§ 8), codes d'erreur
   (`invalid-credentials`, `invalid-input`, `not-found`, `storage_unavailable`), rate-limit.
4. **Architecture** : aucun SQL ni driver hors infrastructure ; routes sans logique métier ;
   core inchangé (règles réutilisées, jamais dupliquées) ; gardes d'architecture vertes ;
   `npm run check` vert.
5. **Frontière respectée** : aucun champ de synchronisation (device_id, client_timestamp,
   versions, tombstones) dans le schéma ni dans les payloads.
6. **Documentation** : ce dossier mis à jour avec les statuts réels (code présent, tests
   exécutés — échelle à 5 dimensions), jamais extrapolés.

## 14. Découpage d'implémentation recommandé (réalisé — voir § 15)

| Étape | Contenu                                                                                                                 | Validation                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1     | Outillage MySQL (driver, connexion, migrations, configuration)                                                          | Migrations applicables sur la base locale ; aucune écriture de données métier |
| 2     | Schéma : `stock_entries` + matérialisation minimale des référentiels (T-1) — arbitrage T-1/T-2/T-3/T-4/T-5 au préalable | DDL relu et validé ; FK actives                                               |
| 3     | Port `StockRepository` + adaptateur MySQL (infrastructure)                                                              | Tests repository sur MySQL réel (critère 1)                                   |
| 4     | Module de routes `/api/stock` + auth + erreurs + rate-limit                                                             | Tests HTTP (critère 3) + isolation (critère 2)                                |
| 5     | Campagne de validation complète + mise à jour de ce dossier                                                             | `npm run check`, rapports datés, statuts réels                                |

Le rebranchement du client (T-9) et toute synchronisation sont **hors** de ce découpage.

## 15. Réalisation de l'Étape B (GO « Étape B Stock », 03/12/2026 — non commité)

### 15.1 Fichiers créés / modifiés

| Fichier                                                                     | Contenu                                                                                                                                                                                                                                                                                                                                                                                               | Statut                                                                          |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `server/infrastructure/mysql/migrations.ts`                                 | Migrations `001_referentials` (users/ingredients/units, PK seules — option A) et `002_stock_entries` (PK composite, FK RESTRICT nommées, CHECK quantité > 0 et quantité ⇔ unité, DATETIME(3)) ; verrou nommé `GET_LOCK` contre les runners concurrents                                                                                                                                                | **Code présent, migrations appliquées sur le MySQL réel** (journal : 2 entrées) |
| `server/stock/stockRepository.ts`                                           | **Port** `StockRepository` (list/get/put/delete), types du modèle (`StockEntryState`, `DesiredStockState`), codes d'erreur stables (`StockRepositoryError`) — TypeScript pur, aucun SQL                                                                                                                                                                                                               | **Code présent**                                                                |
| `server/infrastructure/mysql/stockRepository.ts`                            | Adaptateur MySQL : PUT état final en transaction avec `FOR UPDATE` (no-op T-5 sous verrou), comparaison no-op à la précision DECIMAL(14,4), DELETE idempotent (T-4), horodatage serveur UTC (SOC-10), FK traduites **par nom de contrainte** (1452 → `unknown-ingredient`/`unknown-unit`/`unknown-user`)                                                                                              | **Code présent, testé sur MySQL réel**                                          |
| `server/infrastructure/memory/stockRepository.ts`                           | Adaptateur mémoire (référence de contrat, exécution sans base,FK simulées optionnelles pour les tests)                                                                                                                                                                                                                                                                                                | **Code présent, testé**                                                         |
| `server/routes/stockRoutes.ts`                                              | Les 4 routes `/api/stock` : auth Bearer (invités refusés), rate-limit dédié (120/min, option `stockLimit`), validation structurelle (ids ≤ 64/24) + **règles du core**, traduction des codes (400/401/404/204/503), aucune logique métier, aucun SQL                                                                                                                                                  | **Code présent, testé (16/16)**                                                 |
| `server/app.ts`                                                             | Câblage : adaptateur MySQL quand MYSQL_USER+MYSQL_DATABASE configurés, sinon `null` → 503 (même honnêteté qu'un DataStore absent) ; configuration partielle = erreur de démarrage bruyante                                                                                                                                                                                                            | **Code présent**                                                                |
| `server/infrastructure/mysql/errors.ts`                                     | Correction de classification : match sur **les deux graphies** mysql2 (`code` chaîne `ER_*` ET `errno` numérique — l'ancien code comparait des entiers à des chaînes et ne classait jamais) ; knex place le texte du driver dans `sqlMessage`                                                                                                                                                         | **Code présent, testé sur MySQL réel**                                          |
| `server/infrastructure/mysql/migrations.test.ts`, `stockRepository.test.ts` | Suites gated (skip propre sans MYSQL_*) : runner (idempotence, échec→reprise) et dépôt réel (CRUD, FK, isolation, concurrence, no-op, précision DECIMAL) ; fixtures de test dédiées nettoyées en afterAll — aucun seed métier                                                                                                                                                                         | **Exécutées : 2/2 et 10/10**                                                    |
| `server/routes/stockRoutes.test.ts`                                         | Contrat HTTP complet sur l'adaptateur mémoire : 4 routes, payloads (présence / quantité), codes, isolation (SOC-9), guest 401, DELETE 204 idempotent, PUT no-op, rate-limit 429, 503 sans dépôt                                                                                                                                                                                                       | **Exécuté : 16/16**                                                             |
| `src/core/kitchen/entries.ts`                                               | **Refactor source unique** : `checkStockQuantityUnitDetailed` (codes détaillés pour le socle : `invalid-quantity`/`missing-unit`/`unexpected-unit`/`invalid-unit`) + `checkStockQuantityUnit` (graphie historique `quantity`/`unit`, déléguée) ; `checkStockEntryStructure` délègue — aucune règle dupliquée ; **comportement legacy inchangé** (parité : le parseur traitait déjà null comme absent) | **Code présent, 75/75 tests core verts**                                        |

### 15.2 Découpage § 14 — statuts réels

| Étape                                                                    | Statut                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| 1 — Outillage MySQL                                                      | Réalisé (Étape A, validé sur MySQL réel)                                                   |
| 2 — Schéma `stock_entries` + référentiels (T-1/T-2/T-3/T-4/T-5 arbitrés) | **Réalisé** : migrations appliquées, FK actives, journal 2 entrées                         |
| 3 — Port + adaptateur MySQL                                              | **Réalisé** : 10/10 sur MySQL réel (CRUD, FK, isolation, concurrence, no-op, précision)    |
| 4 — Routes `/api/stock` + auth + erreurs + rate-limit                    | **Réalisé** : 16/16 sur le contrat HTTP                                                    |
| 5 — Campagne complète + mise à jour du dossier                           | **Réalisé** : suite complète 1 418/0, typecheck 0, lint 0 — ce § 15 en est la consignation |

### 15.3 Points à retenir (décisions d'implémentation consignées)

- **Classification des erreurs SQL corrigée** : mysql2 expose `code` (chaîne `ER_*`) et `errno`
  (nombre) ; l'Étape A comparait `code` à des nombres — **aucune erreur n'aurait été
  classée** ; les deux graphies sont désormais prises en compte, avec tests réels.
- **No-op et précision DECIMAL** : la comparaison de no-op se fait à la précision stockée
  (`toFixed(4)` vs la chaîne DECIMAL) — un PUT répété reste un no-op même pour une valeur
  non représentable exactement en binaire.
- **`unknown-user` documenté** : tant que le référentiel `users` n'est pas peuplé (GO
  distinct, § 12 ter f), toute écriture d'un compte réel est refusée par la FK —
  **comportement attendu**, traduit 400 `invalid-input`/`unknown-user`.
- **Verrou de migration** : `GET_LOCK('socle_stock_migrations', 30)` sérialise deux
  runners (CLI concurrents, suites de tests parallèles).
- **Dégradation sans MySQL** : sans configuration MYSQL_*, les routes répondent 503
  `storage_unavailable` (même contrat qu'un DataStore absent) ; une configuration
  **partielle** est une erreur de démarrage bruyante.

### 15.4 Hors périmètre (inchangé)

Rebranchement client (T-9), synchronisation (SOC-11), peuplement des référentiels (GO
distinct), suppression de compte (T-8) — les statuts du dépôt : code présent, tests exécutés ;
**non commité** (GO distinct), jamais « livré ».

## 16. Finalisation L3 — le socle est branché sur les sessions U2 (GO L3, exécuté)

Mise à jour du § 9 après finalisation : les routes `/api/stock` ne vérifient plus le
token HMAC de l'ancien système — le propriétaire provient d'une **session opaque U2**
(migration 004) vérifiée par un pont dédié (`server/authentication/sessionHttp.ts`) :
le porteur du Bearer est résolu par `findByHash` (SHA-256 du token opaque, jamais
stocké), les fenêtres idle/absolue et la révocation sont appliquées, puis le
renouvellement glissant amorti (`touch`) est effectué — le même mécanisme validé que
le login. **Les invités n'ont aucun compte U2 : leur token est inconnu (401)** — leur
stock reste local (SOC-9 inchangé). L'ancien `verifyUserSessionToken` n'est plus
utilisé par ce socle (les autres routes continuent jusqu'à leur propre rebranchement —
U4/U5, hors périmètre). Le câblage est fail-closed : sans vérificateur, rien ne
s'authentifie (jamais de repli silencieux vers l'ancien HMAC).

Le référentiel est **peuplé de façon idempotente** depuis les graines canoniques du
noyau (`db:seed-referentials` — 118 `ingredients`, 36 `units` au peuplement initial ;
une ré-exécution n'insère rien ; toute divergence de graine (id trop large, doublon)
est refusée avant écriture, jamais masquée par INSERT IGNORE). Un parcours de bout en
bout automatisé (compte U2 réel de test, créé via la composition transactionnelle et
**nettoyé après vérification de zéro résidu**) exerce PUT/GET/DELETE HTTP sur MySQL
réel : validité, expiration (fenêtre idle), révocation, isolation inter-comptes,
présence déclarée, refus métier (`unknown-ingredient`, appariement quantité/unité) et
idempotence du DELETE (T-4) — la portée SOC-9/SOC-10 est conservée.
