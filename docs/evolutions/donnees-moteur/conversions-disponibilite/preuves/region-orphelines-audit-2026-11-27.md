# Audit lecture seule des orphelines de `region_translations` (2026-11-27)

**Objet** : les 328 lignes de traduction de régions sans correspondance dans l'espace
isolé (`demo-chnawa-i18n-sweep`). **Aucune suppression, modification ou migration** —
lecture seule (artefact : `.vitest/audit-region-orphans-2026-11-27/orphan-audit.json`).

## 1. Origine — établie

La migration « Option 2 » (unicité globale des ids de région, commit `8bbf4ef`) a
**requalifié les ids de région partagés par plusieurs pays** : 164 anciens ids ont été
renommés vers des ids qualifiés `<pays>_<regionId>`. Le sweep a ensuite écrit les
traductions des **nouvelles** lignes. Les 328 lignes orphelines sont les traductions
des **164 anciens ids** (ar : 164, fr : 164 — 939 entités au total, 2 206 lignes dans
la collection).

## 2. Absence de correspondance — mécanisme

Un ancien id (ex. `01`, la région « Lagunes ») n'est plus porté par aucune région
vivante : la correspondance durable `migration_region_ids` (`old_id → new_id`, 164
entrées, persistée) existe et **couvre 100 % des orphelines** (`orphansMappableToNew:
328/328`). Aucune ligne n'est irrécupérable : chaque orpheline pointe vers une région
vivante via le mapping.

## 3. Références encore utilisées — aucune

- **Pays** : aucune référence d'id ancien ne subsiste dans les documents de pays
  (0 référence obsolète après la migration des régions — vérifié sur les 32 pays) ;
- **Règles/lectures** : la lecture des régions passe par les ids vivants ; les
  orphelines ne sont **atteignables par aucun chemin de lecture** (leur `entity_id` ne
  correspond à aucune entité existante) ;
- **Contenu** : ce sont les traductions du « premier rédacteur » (contenu historique),
  conservées telles quelles — jamais réinterprétées pendant la migration des ids.

## 4. Risques — conservation vs suppression

| | Conservation | Suppression |
|---|---|---|
| Données | 328 lignes inertes, jamais lues, ~2 langues × 164 entités | rien d'irrécupérable : le contenu (« Lagunes »…, 164 noms distincts) est **connu** et archivé |
| Risque | aucun fonctionnel ; légère dette de stockage | perte du verbatim si le mapping était refait depuis zéro (le mapping persiste, donc non) |
| Requête/SQL | compatibles (lignes orphelines = clés étrangères mortes, jamais jointes) | nettoyage simple, idempotent, réversible depuis la sauvegarde |

## 5. Possibilités de récupération / rattachement

- **Rattachement possible à 100 %** : chaque ligne peut être **transférée** vers la
  région vivante (`new_id` du mapping) — un rapprochement ligne par ligne
  `TRA_<old>-<lang>` → `TRA_<new>-<lang>` ; si la cible possède déjà une ligne
  (`TRA_<new>-<lang>` existe), c'est le cas général : la valeur cible vient d'un
  rédacteur plus récent — **divergence à arbitrer** (garder la nouvelle, conserver
  l'ancienne en commentaire, ou fusion manuelle par le chef) ;
- **Conservation archivée** : les 328 lignes peuvent rester en base, inertes, avec le
  dump archivé comme double de sécurité ;
- **Suppression simple** : idempotente (marqueur de complétion), réversible depuis le
  dump archivé, zéro impact sur les lectures.

## 6. Recommandation (décision du chef attendue)

1. **Rattacher automatiquement uniquement les lignes sans conflit** (cible sans ligne
   existante — à mesurer avant toute opération) ;
2. **Arbitrer manuellement les conflits** (164 entités × 2 langues dont la cible a
   déjà son nom) : proposition par tableau (ancien nom / nouveau nom / région) ;
3. ou **conservation/suppression** simple sans transfert.
   Dans tous les cas : dump avant/après, marqueur, idempotence, rapport de preuve —
   même protocole que la campagne `unit_aliases`.

## 7. Tableau d'arbitrage (2026-11-27, lecture seule — découverte importante)

**Artefact** : `.vitest/audit-region-orphans-2026-11-27/arbitration-table.json` — les
164 anciens ids avec : nouvel id du mapping, noms ancien fr/ar, noms ACTUELS fr/ar de la
région cible du mapping, classification des conflits.

**Découverte — le mapping `old_id → new_id` ne doit PAS servir au rattachement** : chaque
ancien id était partagé par plusieurs pays ; le mapping ne retient qu'UN représentant
(« premier rédacteur »). Exemple réel : `10 → tr_10` alors que le contenu ancien de `10`
est « Denguélé » (Côte d'Ivoire) et que `tr_10` porte « Balikesir » (Turquie) —
**164/164 divergences de ce type** (0 cas identique, 0 cas sans divergence). Un
rattachement mécanique via le mapping attribuerait chaque nom ancien à une région
d'un AUTRE pays : **sémantiquement faux, à proscrire**.

**Voie de rattachement correcte — vérifiée : par nom exact** : les 164 noms français
anciens existent tous dans le registre vivant sous leurs ids qualifiés par pays
(**164/164 trouvés** par lecture directe de `region_translations`, ex. « Denguélé » →
région de CI). Le rattachement sémique correct est donc :
`traduction ancienne (old_id, nom)` → `région vivante portant CE NOM` — jamais
via le mapping.

**Correspondance par pays (2026-11-27, lecture seule)** — `country-correspondence.json` :
pour chacun des 164 anciens ids : pays concernés (nom exact), ids qualifiés vivants,
noms actuels fr/ar. **Preuve : 164/164** — chaque traduction historique (fr ET ar) est
conservée **verbatim** sur la ou les régions vivantes portant le même nom (le sweep a
réécrit les deux langues sur chaque région pays). **Anomalie ouverte signalée** : pour
certains anciens ids, une région vivante porte encore l'identifiant nu (ex. `10`) en
plus de l'id qualifié — l'appartenance exacte de ces lignes à une région encore vivante
est à clarifier avant toute suppression (jamais interprétée).

## 8. Limitation explicite (chef, 27/11) et inventaire des identifiants nus

**Aucune conclusion de suppression des 328 lignes n'est portée tant que l'anomalie des
anciens identifiants nus n'est pas résolue.** Inventaire exécuté (lecture seule,
`bare-ids-inventory.json`) :

| Constat | Résultat |
|---|---|
| Anciens ids (clés du mapping) encore **vivants** dans `region_translations` | **164 / 164** — tous portent leurs traductions fr **et** ar (les « 328 orphelines » sont en réalité les traductions de ces 164 entités vivantes) |
| Référencés par un document de pays | **10 / 164** (audit d'impact approfondi du 27/11 — voir § 9) : `IT.regions[13].id=88`, `IT.regions[14].id=82`, `ML.regions[1..8].id=7,1,8,2,5,4,3,6` — les 154 autres ne sont référencées par **aucun** document de pays |
| Statut | **164 « ambigus »** : entités vivantes non référencées, doublons désignés de leurs voisins qualifiés (mêmes noms, vérifiés dans `country-correspondence.json`) |
| Réellement orphelin | **0** |

**Diagnostic de travail validé par le chef (27/11)** : **164 entités historiques non
référencées, potentiellement redondantes avec leurs équivalents qualifiés par pays** —
- les 164 identifiants (clés du mapping) : intacts dans `bare-ids-inventory.json` ;
- les 328 traductions fr/ar qui les portent : intactes ;
- **0 référence** depuis les documents des pays (chaque pays référence l'id qualifié) ;
- la correspondance par pays des noms est démontrée (`country-correspondence.json`,
  164/164, fr et ar verbatim) ;
- les entités historiques **restent présentes** dans le registre vivant ;
- leur devenir **reste soumis à l'arbitrage du chef** (audit d'impact en cours avant
  toute proposition de suppression). Aucune suppression, réaffectation ou
  modification n'a été effectuée.

## 9. Audit d'impact transversal (27/11, lecture seule — `impact-audit.json`)

**Méthode** : scan récursif de **toutes** les collections persistées de l'espace
(countries, addresses, users, recipes, ingredients, planner, kitchen, grocery,
traductions, catégories, migrations…) à la recherche de toute valeur chaîne égale à un
des 164 anciens ids (les champs `entity_id` légitimes de `region_translations` exclus).

| Collection | Documents scannés | Références trouvées |
|---|---|---|
| `countries` | 35 | **10 hits initiaux — INVALIDÉS** : le script de scan a utilisé les **indices** du tableau d'inventaire (`'0'…'163'`) au lieu des vrais anciens ids ; aucun des 10 ids (« 88 », « 82 », « 7 », « 1 »… « 6 ») n'est une clé du mapping (vérifié contre `arbitration-table.json`). Ce sont des **ids légitimes mono-pays jamais partagés** (IT : Sardegna, Sicilia ; ML : les 8 régions), jamais renommés, hors du périmètre des 164 |
| `recipes` / `ingredients` / toutes traductions / catégories / kitchen / planner | 119 / 118 / 2 206 / 357 / 354 / 36 / 9 | **0** |
| `migration_region_ids` | 453 | 10 (champs `old_id` légitimes de l'artefact de migration) |

**Corrections apportées au diagnostic** :
1. l'affirmation initiale « 0/164 référencées » est **confirmée** : les « 10 hits » étaient un faux positif du script (indices au lieu d'ids — voir ci-dessus) ; le champ
   `Country.regions` (forme faisant foi : `regions: Region[]` avec `{id, name_fr,
   name_ar}` intégré — `src/core/accounts/types.ts`) porte encore **10 références
   nues** dans **IT et ML** ; chaque région de ces références existe avec ses
   traductions fr/ar dans `region_translations` ;
2. les 10 ids IT/ML ne sont **pas** des anciens ids partagés : jamais dans le mapping,
   jamais qualifiés — **identifiants mono-pays légitimes**, hors périmètre (`itml-ten-cases.json`) ;
3. la couverture par les ids qualifiés est démontrée pour les 164 anciens ids : le
   scan corrigé ne trouve **aucune référence** hors `region_translations` (entités
   elles-mêmes) et `migration_region_ids` (artefact légitime).

**Conséquence pour la proposition de nettoyage** : le périmètre sûr ne peut inclure
que les entités historiques **non référencées** (154 sur 164, à re-établir
exactement), **jamais** les 10 référencées par IT/ML ni leurs 20 traductions. Le
devenir des 10 références nues (qualification ou reconnaissance légitime) est un
**arbitrage du chef**. Aucune suppression ni modification n'a été effectuée.
