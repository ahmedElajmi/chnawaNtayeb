# Sweep des collisions d'identifiants de catégories — rapport du 28/11/2026 (lecture seule)

**Objet** : exécution du contrôle demandé par le chef (GO 28/11) sur `demo-chnawa-f1`, selon le
plan `preuves/sweep-categories-plan-2026-11-28.md`. **Zéro écriture** dans toute collection ;
émulateur local `127.0.0.1:8080` exclusivement, projet épinglé vérifié, aucun credential distant.

## 1. Résultat des contrôles

| Étape | Contrôle | Résultat |
|---|---|---|
| Préconditions | émulateur local, projet épinglé `demo-chnawa-f1`, mode lecture seule verrouillé, plan archivé présent | PASSÉ |
| Inventaire (lecture seule) | `recipe_categories` : **0** document vivant (+0 tombstone) ; `ingredient_categories` : **0** (+0) ; `category_translations` : **0** ligne | Constat (voir § 2) |
| Backup | capture intégrale des 3 collections (tombstones inclus), `.vitest/audit-sweep-categories-2026-11-28/backup-before.json` | PASSÉ (capture, restauration non exécutée faute de contenu — voir § 2) |
| Intersection globale des ids | `0 × 0` ids comparés — **intersection vide** | PASSÉ (vacuum — voir § 2) |
| Contrôle des traductions | chaque catégorie vivante porte ses lignes `TRA_…` | PASSÉ (vacuum) |
| Références croisées | 0 ingrédient vérifié, aucune référence pendante | PASSÉ (vacuum) |
| Écritures | **aucune** — byte-vérification implicite : aucun appel d'écriture dans le script (mode lecture seule par construction) | PASSÉ |

## 2. Constat majeur — résultat conforme mais **vacuum**

L'espace de démonstration `demo-chnawa-f1` ne contient **aucune donnée de catégorie** (aucun
arbre, aucune traduction, aucun ingrédient — cohérent avec les inventaires de la campagne M4 du
28/11 : `ingredients: 0`). L'intersection « vide » constatée n'est donc **pas une preuve
d'unicité réelle** : il n'y a rien à faire entrer en collision dans cet espace.

**Conséquence honnête** : le contrôle m7 sur données réelles (les arbres du chef en base)
n'est **pas démontrable** par ce sweep. Deux voies possibles, au choix du chef :

1. **Amorcer des données de catégorie dans un espace d'émulateur** (copie de forme réelle ou
   seed élargi) puis relancer le sweep — démonstration sur données représentatives, toujours
   sans toucher la base réelle ;
2. **Étendre le contrôle à la base réelle** — opération distincte exigeant une décision
   explicite (accès base, lecture seule garantie), hors périmètre actuel.

Aucune de ces voies n'est engagée sans GO. Les garde-fous du plan (divergence signalée, jamais
écrasée ; aucune correction automatique) restent en vigueur pour toute exécution future.

## 2 bis. Seconde exécution (28/11, soir — GO de reprise du chef)

Re-exécution intégrale du sweep lecture seule sur `demo-chnawa-f1` (script inchangé, zéro
écriture) : **résultat identique** — inventaires vides (0 catégorie, 0 traduction, 0 ingrédient),
intersection vide, aucune référence pendante, aucun écrit. Le constat vacuum est **confirmé** ;
l'unicité réelle reste ouverte (voies § 2). Artefacts régénérés dans
`.vitest/audit-sweep-categories-2026-11-28/`.

## 3. Statuts (échelle 5 dimensions)

| Dimension | Statut |
|---|---|
| Décision acceptée | GO du chef 28/11 (lecture seule, `demo-chnawa-f1`) |
| Code présent | script de sweep lecture seule `.vitest/audit-sweep-categories-2026-11-28/` (hors Git) |
| Tests exécutés | OUI — sweep du 28/11 sur `demo-chnawa-f1`, tous contrôles passés, **zéro écriture** |
| Code commité | rapport de ce jour (commit documentaire) ; script hors Git |
| Fonctionnalité livrée | NON — aucune donnée modifiée, aucun environnement réel touché |

## 4. Conclusion

Conformité technique du sweep sur l'espace demandé : **aucune collision, aucune écriture,
aucune divergence**. La vérification de l'unicité réelle des ids de catégorie reste **ouverte**
sur données représentatives ou réelles — deux voies proposées au chef (§ 2). La correction m7
(unicité globale à l'écriture, problème `id-taken`) reste la garantie permanente côté
interface et core ; le sweep ne fait que vérifier l'existant.
