# Campagne migration des ids de régions (Option 2) + re-sweep i18n — espace isolé (2026-11-26)

**Objet** : appliquer la décision du chef (26/11, **Option 2 — unicité GLOBALE des ids de
`Region`**) dans l'**espace de données isolé** `demo-chnawa-i18n-sweep` (jamais
`demo-chnawa-f1`, jamais la production) avec l'**adaptateur Firestore réel**, puis
ré-exécuter le sweep i18n sur les régions refusées par la campagne précédente.

**Code** : commit `8bbf4ef` (`feat(i18n): global uniqueness of region ids with persisted
migration plan`) — cœur (`regionIds.ts`, `countries.ts`), migration serveur
(`regionIdMigration.ts`), collection `migration_region_ids` (règles : lecture admin,
écriture éditeur).

## 1. Méthode

- Émulateur réchauffé par le shim temporaire `tmp-admin-cert-preload.cjs` (jamais
  commité) ; `FIRESTORE_EMULATOR_HOST=localhost:8080` ; adaptateur `createFirestoreStore`
  **réel** sur le projet isolé `demo-chnawa-i18n-sweep` (état : semé par la campagne 2,
  sweep ×2, 3 810 lignes en base, régions en divergence).
- Script temporaire `scripts/diagnostics/tmp-region-migration-campaign.ts` (jamais
  commité) : `migrateRegionIds` → sweep RUN 1 → sweep RUN 2 → contrôles ciblés.
- Scripts temporaires d'inspection et de vérification exhaustive
  (`tmp-inspect-orphans.ts`, `tmp-inspect-ca.ts`, `tmp-verify-regions.ts` — jamais
  commités) ; **tous supprimés après la campagne**.
- Artefacts bruts : `.vitest/audit-region-ids-2026-11-26/` (rapports JSON des runs,
  vérification exhaustive, contrôles) — ignoré par Git.

## 2. Résultats de la migration (`migration-report.json`)

| Compteur | Valeur réelle |
|---|---|
| Pays lus | 35 |
| **Lignes de correspondance persistées** (`migration_region_ids`) | **453** |
| Pays réécrits (atomique, un par un) | 32 |
| **Régions renommées** (`<pays>_<regionId>`) | **453** |
| Adresses utilisateur remappées | 0 (aucun utilisateur dans l'espace isolé) |
| Cas non résolubles (`unresolvable`) | **0** |
| Collisions restantes (vérification finale) | **0** |

**Règle symétrique appliquée** : tout id porté par ≥ 2 pays est qualifié dans **tous** les
pays porteurs (ex. `01` porté par CI, DZ, MR, SA, TR → `ci_01`, `dz_01`, `mr_01`,
`sa_01`, `tr_01`) ; ids uniques inchangés. Les **noms ne sont jamais touchés** — seule
l'identité bouge. Correspondance ancien → nouveau **persistée** (453 lignes, une par
pays + ancien id), réutilisable en reprise.

## 3. Re-sweep i18n (`sweep-run1.json`, `sweep-run2.json`)

| Compteur | RUN 1 | RUN 2 (idempotence) |
|---|---|---|
| Lignes écrites | **906** (453 régions renommées × fr + ar) | **0** |
| Lignes sautées | 3 482 | 4 388 |
| Divergences | **0** | **0** |
| Diffs | **0** | **0** |

Les 578 lignes refusées par la campagne 2 sont désormais écrites **sous les nouveaux ids
qualifiés**, chacune avec le nom **de son propre pays** — jamais écrasées, jamais
fusionnées.

## 4. Vérification exhaustive (`full-verification-v2.json`)

Parcours des **pays stockés post-migration** (les noms n'ont jamais été touchés) :

| Contrôle | Résultat |
|---|---|
| Régions stockées / régions de la graine | **939 / 939** — appariement par nom complet, 0 non appariée |
| Lignes vérifiées (fr + ar, chaque région) | 1 878 |
| Lignes manquantes | **0** |
| Lignes fausses (contenu ≠ nom de la graine) | **0** |

**Aucune perte, aucune divergence inexpliquée, références cohérentes** : chaque région a
sa ligne `fr` et `ar` sous son id actuel, avec son nom exact ; la correspondance
persistée est cohérente à 453/453 (`planCoherent`, `planBroken` vide) ; seconde
exécution du sweep sans aucune écriture (idempotence).

## 5. Anomalie documentée : lignes orphelines héritées de la campagne 2

**328 lignes orphelines** (164 anciens ids × fr + ar) restent dans `region_translations`
(ex. `TRA_01-fr` « Lagunes »). **Provenance exacte** : la campagne 2 (antérieure à toute
migration d'ids) a écrit **une ligne par id distinct** — pour un id collisionnant, la
ligne portait le nom du **premier rédacteur** et les autres porteurs étaient refusés en
divergence. La migration a ensuite qualifié **tous** les porteurs : la ligne sous
l'ancien id ne correspond plus à aucune région. Le sweep ne détruit jamais : ces lignes
restent. **Aucune lecture n'y réfère** (aucune région actuelle ne porte ces ids) —
inoffensives pour la lecture, elles attendent une décision de nettoyage (lot distinct).

## 6. Réconciliation des chiffres des deux campagnes

- La campagne 2 avait compté **289 divergences de régions** (instances en divergence ×
  ligne) : sur 453 régions collisionnantes, **164** avaient une ligne (premier
  rédacteur), les **289** autres étaient refusées — 289 × 2 langues = **578 lignes
  refusées** ✓.
- Les **164 ids collisionnants** couvrent les **453 régions** renommées (certains ids
  portés par 3 à 5 pays) ✓.
- 939 régions = 453 renommées + 486 conservées ; 650 ids distincts avant migration =
  486 encore portés + 164 orphelins ✓.

## 7. Statuts (échelle à 5 dimensions)

| Élément | Statut |
|---|---|
| Décision Option 2 | Acceptée (chef, 26/11) |
| Code présent | Oui — commit `8bbf4ef` (lu dans l'arbre) |
| Tests exécutés | Oui — 1 302 unitaires passés / 8 skips ; campagne émulateur réelle (ce rapport) |
| Code commité | Oui — `8bbf4ef` |
| Fonctionnalité livrée | **Non** — espace de campagne isolé uniquement ; aucune donnée réelle du chef migrée (décision distincte) |
| Push / PR / merge / release / déploiement | **Non autorisés** (GO F2 local uniquement) |

## 8. Points ouverts

1. **Nettoyage des 328 lignes orphelines** (164 anciens ids) : décision du chef (lot
   distinct ; le sweep ne détruit pas par conception).
2. **Application sur les données réelles du chef** : décision distincte, après bilan.
3. La revue du tableau d'audit consolidé reste obligatoire avant toute application de
   références de conversion aux ingrédients.
