# Préflight — nettoyage des 164 entités de régions historiques non référencées

**Date** : 27/11/2026 · **Espace** : émulateur uniquement (`demo-chnawa-i18n-sweep`) · **Exécution : aucune suppression lancée** — ce dossier attend le GO du chef.

## 1. Périmètre candidat validé par le chef

- **164 entités** historiques non référencées = les clés de `migration_region_ids`
  (`arbitration-table.json`, ids partagés historiques devenus qualifiés).
- **328 documents** de traduction de `region_translations` (`entity_id` ∈ 164, fr/ar).
- **Exclus définitivement** (arbitrage du chef) : les 10 identifiants IT/ML (`88`,
  `82`, `1`…`8` — Sardegna, Sicilia, les 8 régions du Mali) : légitimes mono-pays,
  jamais partagés, jamais renommés, **inchangés**.

## 2. Liste exhaustive et correspondances

- `cleanup-dump-region-entities.json` : `entities` (164 ids triés) + les 328
  documents complets avec leurs ids de ligne (`TRA_<entity>-<lang>`).
- Répartition vérifiée : **164/164 entités portent fr et ar** (2 documents chacune).
- Correspondance old→new : `migration_region_ids` (artefact, protégé — non modifié) ;
  démonstration par pays : `country-correspondence.json` (164/164, fr et ar verbatim
  sur les régions qualifiées vivantes).

## 3. Contrôles d'absence de références (`cleanup-preflight.json`)

Scan récursif **de toutes** les collections persistées (countries, addresses, users,
profiles, recipes, ingredients, kitchen, planner, grocery_lists, matching_settings,
languages, toutes traductions, catégories, workspaces) pour toute valeur chaîne égale
à un des 164 ids, à l'exclusion documentée de :

- les champs `entity_id` légitimes de `region_translations` (les entités elles-mêmes) ;
- les champs `old_id` de `migration_region_ids` (artefact de migration, conservé) ;
- les champs `language` : **justification** — les ids `fr` et `ar` coïncident avec des
  codes de langue (238 + 236 + 18 hits bruts, tous sur `language`) ; sémantique
  différente, faux positifs exclus.

**Résultat corrigé : 0 référence étrangère** — aucune collection, aucun document,
aucun champ hors les exclusions ci-dessus. Aucune relation métier (recettes,
ingrédients, adresses, planning, courses, matching) ne dépend des 164 entités.

## 4. Dump et restauration

- Dump intégral écrit AVANT toute suppression :
  `cleanup-dump-region-entities.json` (horodaté, projet identifié).
- **Round-trip EN MÉMOIRE (fidélité du dump uniquement)** : relecture du dump écrit +
  comparaison JSON des 328 documents et des 164 ids → `roundTripOk: true`. Ce test
  valide que le dump contient bien, à l'identique, les documents d'origine.
- **Restauration RÉELLE dans l'émulateur : TESTÉE (27/11, essai isolé)** — voir § 4 bis.

## 5. Protections hors périmètre (garanties prévues — campagne NON lancée)

**Aucune comparaison byte-stable post-campagne n'a été exécutée** : l'exécution n'est
pas lancée. Les vérifications ci-dessous sont des **garanties prévues**, à exécuter
avant/après la campagne réelle (méthode éprouvée de la campagne `unit_aliases`) ; au
préflight, seule l'empreinte de référence sera relevée avant exécution, pour servir de
comparaison. Listes protégées :

- les **164 régions qualifiées** et leurs traductions (`TRA_<new_id>-fr/ar`) ;
- les documents `countries` (IT/ML inclus — **jamais touchés**) ;
- les collections : users, profiles, addresses, recipes (+ traductions),
  ingredients (+ traductions), catégories, kitchen, planner, grocery_lists,
  matching_settings, languages, workspaces ;
- les artefacts `migration_region_ids` et `migration_unit_ids` ;
- l'ensemble des dumps et rapports historiques.

Méthode : empreinte byte-stable de chaque collection hors périmètre relevée **avant**
la campagne, re-vérifiée **après** ; toute divergence = **arrêt immédiat** et
restauration. Ce contrôle n'a **pas** encore été exécuté (rien n'a été supprimé).

## 6. Mécanisme d'exécution prévu (modèle `unitAliasesRemoval`, éprouvé)

1. **Pré-contrôles** : 0 référence étrangère, dump écrit + `roundTripOk`, émulateur
   uniquement (garde « refus hors émulateur »).
2. **Marqueurs de suppression** au contrat (portable Firestore/SQL) sur les 328
   documents, **en dernier le marqueur de complétion**
   (`REGION_CLEANUP_COMPLETED`).
3. **Idempotence** : 2ᵉ exécution = 0 écriture ; reprise après interruption possible
   (documents déjà marqués non réécrits).
4. **Purge physique** = étape adaptateur séparée (admin SDK), après vérifications.
5. **Vérifications post** : 0 document restant pour les 164 ids, 0 référence pendante,
   comparaisons byte-stable hors périmètre toutes conformes.
6. **Réversibilité** : restauration depuis le dump (relecture → écriture verbatim),
   testée en mémoire au préflight.
7. **Conditions d'arrêt** : toute écriture hors des 328 documents, toute divergence
   byte-stable, tout document inattendu (id non listé, `deleted` déjà présent),
   émulateur indisponible → arrêt sans écriture supplémentaire, anomalie signalée
   (jamais interprétée), restauration au choix du chef.

## 7. Statut

- Préflight exécuté (lecture seule + écriture du dump/du rapport dans `.vitest/`).
- **Exécution : NON lancée** — GO du chef requis.
- Scripts temporaires de préflight supprimés après campagne ; artefacts conservés.

## 4 bis. Essai réel de restauration (27/11, GO du chef — `restore-trial.json`)

**Espace** : projet d'émulation **isolé** `demo-chnawa-region-restore-trial` (créé
vide, garde « non vide = arrêt ») ; l'espace `demo-chnawa-i18n-sweep` n'est **pas
touché**. Protocole : les autres collections sont copiées de l'espace de référence
(countries, recipes, ingredients, traductions, catégories, `migration_region_ids`),
les 328 documents du dump sont écrits **comme marqueurs de suppression** (simulation
de l'état post-campagne), puis la restauration réécrit chaque document du dump
verbatim. Vérifications :

| Contrôle | Résultat |
|---|---|
| Documents restaurés et relus | **328 / 328** |
| Identifiants couverts | **164 / 164** |
| Fidélité du contenu | **328 différences de `revision` UNIQUEMENT** (révision technique attendue, exclus), **0 divergence réelle** |
| Autres collections | byte-stable : countries, recipes, ingredients, recipe/ingredient_translations, migration_region_ids, catégories — **8/8 `true`** |
| Espace de référence | intact (aucune écriture) |

Le script d'essai (temporaire) a été supprimé après campagne ; la preuve reste dans
`restore-trial.json`.

## 8 bis. Périmètre technique exact (clarification pour arbitrage)

- **Les 164 « entités » ne sont pas des documents** : il n'existe aucune collection de
  régions. Une entité = un identifiant `entity_id` porté par des lignes de
  traduction de `region_translations` (les noms structurés vivent intégrés dans
  `countries.{regions}` — intacts et hors périmètre) et une entrée dans l'artefact
  `migration_region_ids` (**conservé**, jamais supprimé).
- **Marqueurs de suppression** : les **328 documents** `region_translations` de
  `TRA_<id>-fr` / `TRA_<id>-ar` pour les 164 identifiants — eux seuls.
- **Purge physique** : ces mêmes **328 documents**, en étape adaptateur séparée après
  les marqueurs. Aucun autre document n'est marqué ni purgé ; les 10 ids IT/ML et
  leurs lignes restent intacts.
- `migration_region_ids` : artefact de correspondance **non modifié** (conservé pour
  la traçabilité).
