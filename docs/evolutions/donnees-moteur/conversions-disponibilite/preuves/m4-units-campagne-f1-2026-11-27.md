# Campagne M4 — migration du registre des unités vers le modèle cible, espace `demo-chnawa-f1` (2026-11-27)

**Objet** : exécution de la migration M4 (`migrateUnits`, commit `ce62f30`) dans l'espace
de test **`demo-chnawa-f1`** avec l'**adaptateur Firestore réel**, sous les conditions du
chef (émulateur vérifié, sauvegarde archivée, deux exécutions, intégrité, idempotence).

## 1. Pré-contrôles (avant toute écriture)

| Contrôle | Résultat |
|---|---|
| Environnement | `FIRESTORE_EMULATOR_HOST=localhost:8080`, projet épinglé `demo-chnawa-f1` — **jamais la production** (garde dans le script : refus hors émulateur) |
| Sauvegarde archivée | `.vitest/audit-m4-units-2026-11-26/state-before.json` (datée 27/11 16:12) : inventaire complet du registre — **toutes les collections du registre vides** (0 unité, 0 dimension, 0 alias, 0 traduction), dump restaurable |
| Données Q2 préservées | recette `r1` présente avant exécution et **identique après** (`recipes: ["r1"]`) — la campagne ne touche ni les recettes ni leur traduction |
| Collections concernées | `units`, `unit_dimensions`, `unit_translations`, `migration_unit_ids` (écriture) ; `unit_aliases`, `ingredient_units`, `ingredients` (lecture — aucune ligne, aucune référence d'ingrédient) |

## 2. Exécution 1 (`m4-run1.json`)

| Compteur | Valeur réelle |
|---|---|
| Documents d'époque lus | 0 (registre vide — rien à convertir) |
| **Unités cibles créées depuis la correspondance validée** | **35** |
| **Dimensions cibles créées (deux passes)** | **2** (`MASS`, `VOLUME` — `base_unit_id` complété : GRAM / MILLILITER, facteur 1) |
| Lignes de correspondance persistées (`migration_unit_ids`) | **37** (35 × `CODE_<code>` + 2 × `DIM_<code>`) |
| Traductions écrites (`unit_translations`) | **35** (1 ligne `fr` par unité, nom = **le nom français validé** de la table de revue § 6 — aucune description n'existe dans cet espace, rien n'est inventé) |
| Divergences / non résolubles / problèmes d'intégrité | **0 / 0 / 0** |
| Documents d'époque retirés | 0 (aucun) |

Identifiants : `UNT_<20 chiffres>` / `DIM_<20 chiffres>` (générateur centralisé, unicité
vérifiée contre tout l'état de migration) ; correspondance **durable persistée** et
réutilisée à chaque reprise.

## 3. Intégrité et comparaison avant/après

- **Validation du cœur** (`validateTargetRegistry`) sur le registre assemblé : **0 problème** (ids/codes uniques, chaîne de base cohérente, pas de dimension COUNT, facteurs positifs).
- Avant : registre vide. Après : 35 unités + 2 dimensions + 35 lignes de traduction + 37 lignes de correspondance. Aucune donnée Q2 modifiée.

## 4. Exécution 2 — idempotence (`m4-run2.json`)

| Compteur | Valeur |
|---|---|
| Unités / dimensions créées | **0 / 0** |
| Correspondances persistées | **0** |
| Traductions écrites | **0** |
| Divergences / problèmes | **0 / 0** |
| État octet-par-octet identique à l'après-exécution 1 | **true** |

Note de lecture : le compteur `legacyUnitsRead` de la seconde exécution vaut 35 — il
compte les documents `units` lus (désormais des documents cibles `UNT_…`), **0** d'entre
eux étant en forme d'époque (0 planifié, 0 écrit). Correction de nommage prévue dans un
prochain incrément technique.

## 5. Anciennes lignes `unit_aliases`

**Aucune ligne dans cet espace** (0 avant, 0 après — jamais touchées). Le traitement
séparé décidé par le chef (inventaire, sauvegarde, preuve d'inutilité fonctionnelle,
stratégie de reprise) s'appliquera aux espaces qui en portent (l'espace isolé
`demo-chnawa-i18n-sweep` en compte 21).

## 6. Statuts (échelle à 5 dimensions)

| Élément | Statut |
|---|---|
| Décision M4 | Acceptée (chef, 27/11) |
| Code présent | Oui — commit `ce62f30` |
| Tests exécutés | Oui — 1 330 unitaires passés / 8 skips ; campagne réelle (ce rapport) |
| Code commité | Oui — `ce62f30` |
| Fonctionnalité livrée | **Non** — espace de test uniquement ; la bascule stricte de lecture et l'éditeur backoffice sont des incréments distincts après validation des résultats |
| Push / PR / merge / release / déploiement | **Non autorisés** |

## 7. Artefacts et reproduction

- `.vitest/audit-m4-units-2026-11-26/` : `state-before.json` (sauvegarde), `m4-run1.json`,
  `m4-run2.json`, `state-after.json` (ignorés par Git).
- Commande : `FIRESTORE_EMULATOR_HOST=localhost:8080 NODE_OPTIONS="--require
  ./scripts/diagnostics/tmp-admin-cert-preload.cjs" npx tsx
  scripts/diagnostics/tmp-m4-run.ts` (script temporaire, jamais commité, supprimé après
  la campagne).

## 8. Points ouverts

1. Bascule stricte de lecture (après validation des résultats par le chef).
2. Éditeur backoffice des unités (incrément distinct).
3. Traitement séparé des 21 lignes `unit_aliases` de l'espace isolé.
4. Nom du compteur `legacyUnitsRead` à clarifier (incrément technique mineur).
5. La revue du tableau d'audit consolidé reste obligatoire avant toute application de
   références de conversion aux ingrédients.
