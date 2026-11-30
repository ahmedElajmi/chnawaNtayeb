# Campagne de purge physique — 328 traductions de régions historiques (27/11)

**Espace** : émulateur `demo-chnawa-i18n-sweep` uniquement. **GO explicite du chef**
pour la purge physique des 328 documents marqués `deleted: true`. Preuve :
`purge-campaign.json` (+ dump, préflight et campagnes antérieures).

## 1. Contrôles avant exécution (tous passés — tout échec = arrêt immédiat)

- Backup accessible : `cleanup-dump-region-entities.json` (328 documents complets,
  164 ids) + `restore-trial.json` (procédure de restauration testée réellement dans
  un espace isolé) — présents et lus.
- **328/328 documents présents, marqués `deleted: true`**, chacun correspondant
  exactement à la liste du backup validé (contenu = dump + `deleted` +
  `revision` technique seule — tout autre champ = arrêt).

## 2. Exécution (suppression adaptateur, périmètre strict)

- **328/328 documents supprimés physiquement** — suppression directe par le SDK
  admin, limitée aux ids du dump (étape adaptateur de campagne, hors contrat
  portable — conformément à la règle du port `DataStore`).
- **0 écriture, 0 suppression sur toute autre collection** ; aucune donnée métier
  touchée.

## 3. Contrôles après exécution

| Contrôle | Résultat |
|---|---|
| Documents supprimés | **328 / 328** |
| Documents résiduels parmi les 328 ids | **0** |
| État final `region_translations` | **1 878 documents** (exactly 2 206 − 328 — les hors périmètre intacts) |
| Collections protégées (byte-stable) | **11 / 11 `true`** : countries (régions intégrées + IT/ML inclus), recipes, ingredients, recipe/ingredient_translations, category/unit_translations, recipe/ingredient_categories, `migration_region_ids` (453 entrées intactes), `migration_unit_ids` — 0 colonne divergée |
| Idempotence (RUN2) | **0 nouvelle suppression** (aucun des 328 ids n'existe plus) |

## 4. Données préservées (vérifiées byte par byte)

- les régions intégrées dans `countries` et leurs traductions qualifiées ;
- `migration_region_ids` et ses 453 entrées ;
- les 10 identifiants légitimes IT/ML (`88`, `82`, `1`–`8`) et leurs données ;
- les dumps, preuves `.vitest/` et artefacts de traçabilité (aucun supprimé).

## 5. Restauration possible

Le backup pré-purge contient les 328 documents d'origine verbatim ; la
restauration réelle a été testée avec succès dans un espace isolé
(`restore-trial.json` : 328/328, 164/164 ids, fidélité hors révision technique).
Toute restauration ultérieure peut être exécutée sur GO du chef.

## 6. Anomalies et limites

- **Aucune anomalie** : aucun arrêt de précondition, aucune divergence, aucun
  document inattendu.
- Limite documentée : la comparaison de `region_translations` entier avant/après
  change par construction (les 328 documents supprimés) — la preuve
  d'absence de suppression hors périmètre est la combinaison du périmètre strict
  du code (ids du dump uniquement), du compte final **1 878 = 2 206 − 328** et des
  11 empreintes byte-stables des autres collections.

## 7. Statut

- Purge exécutée avec GO explicite du chef ; campagne terminée.
- Script temporaire supprimé après campagne ; preuve conservée dans
  `purge-campaign.json`.
- Opération de nettoyage de données de test — **aucune fonctionnalité de
  suppression logique introduite dans l'application** (le port `DataStore` reste
  inchangé).
- Rapport non commité — GO documentaire attendu ; aucun push/PR/merge/release/
  déploiement.
