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

## 8. Limitation explicite (chef, 27/11)

**Aucune conclusion de suppression des 328 lignes n'est portée tant que l'anomalie des
anciens identifiants nus n'est pas résolue** : tant qu'une région vivante peut encore
porter un ancien identifiant, certaines lignes classées « orphelines » pourraient être
les traductions vivantes d'une région réelle. Un inventaire exhaustif des anciens
identifiants encore présents dans le registre vivant (par pays, traductions fr/ar,
statut réellement orphelin / encore utilisé / ambigu) est préparé séparément.
