# Plan option A — sweep catégories sur jeu représentatif + garde m7 (pré-lecture, 28/11/2026)

**Objet** : mise en œuvre de l'option A choisie par le chef — préparer un **jeu de données
représentatif** dans un **espace émulateur isolé**, y relancer le sweep **strictement en lecture
seule**, et y tester la **garde m7** (unicité globale des ids de catégorie) avec un **scénario de
collision contrôlé**. Les espaces de référence (`demo-chnawa-f1`, `demo-chnawa-f2-m4-legacy`)
ne sont **jamais touchés** ; aucune donnée de référence modifiée, supprimée ou réécrite.

## 1. Espace isolé proposé

| Élément | Valeur |
|---|---|
| Espace | `demo-chnawa-f2-categories-sweep` (nom à valider par le chef) |
| État exigé | **vide à l'ouverture** (contrôle préalable : toute collection non vide = arrêt) |
| Garde | émulateur local `127.0.0.1:8080` exclusivement, projet épinglé vérifié, refus des credentials distants — même discipline que les campagnes M4 |

## 2. Jeu de données représentatif (écrit UNE fois, dans l'espace isolé uniquement)

Données dérivées du **seed intégré** (`src/core/categories` et les arbres du code) — aucune
invention : les deux arbres avec catégories parentes/enfants, ordres, traductions `TRA_<id>-<lang>`
(4 langues), quelques ingrédients référençant des ids de l'arbre ingrédients. **Sans collision** :
les ids des deux arbres restent disjoints. Ce jeu est l'équivalent représentatif d'une base
normale ; il est écrit par un script d'amorçage dédié (une seule exécution, journalisée).

## 3. Séquence des contrôles

1. **Préconditions** : émulateur local, projet épinglé = espace isolé, plan présent, espace vide.
2. **Amorçage représentatif** (unique, journalisé, espace isolé seul) : les deux arbres +
   traductions + quelques références d'ingrédients.
3. **Backup + round-trip de restauration** (mémoire, comme les campagnes M4) avant tout contrôle
   supplémentaire.
4. **Sweep lecture seule** (script existant `sweep-categories-readonly.ts`, adapté au projet
   épinglé) : intersection globale des ids, contrôle des traductions `TRA_`, références croisées.
   **Attendu : aucune collision** — rapport de conformité (non vacuum, cette fois : les
   données existent).
5. **Scénario de collision contrôlé (garde m7)** — **test de la règle d'écriture, sans données
   de référence touchées** :
   - **5a (pur core, aucune écriture)** : appeler `validateCategory` du core avec un candidat
     dont l'id **existe déjà dans l'autre arbre** (par exemple l'id d'une catégorie de
     recettes soumis à l'arbre ingrédients) → attendu : refus, problème **`id-taken`** (traduit
     dans les 4 langues) — pure fonction, aucune donnée écrite ;
   - **5b (collision contrôlée dans les données, espace isolé seul)** : écrire dans l'espace
     isolé un id de catégorie **identique dans les deux arbres** (par ex. `legumes` dans les
     deux arbres, traductions distinctes), puis relancer le sweep lecture seule → attendu :
     **collision détectée et signalée comme divergence** (rapport détaillé : les deux
     catégories, leurs traductions, leurs références) — **arrêt sans correction**, conformément
     à la règle du chef ; la divergence est ensuite **purgée uniquement dans l'espace isolé**
     (opération de nettoyage distincte, journalisée, sous le même GO d'exécution) pour rendre
     l'espace réutilisable ;
   - **5c (contrôle des données réelles simulé)** : vérifier que le même jeu **sans** la
     collision repasse au vert — démonstration que le détecteur distingue les deux cas.
6. **Rapport final** : statuts 5 dimensions, résultats réels, divergences éventuelles isolées.

## 4. Garanties

- Les espaces de référence M4 (`demo-chnawa-f1`, `demo-chnawa-f2-m4-legacy`) ne sont **pas
  ciblés** par le script (projet épinglé vérifié = espace isolé uniquement) ;
- aucune donnée métier réelle modifiée, supprimée ou réécrite — tout se passe dans l'espace
  isolé jetable ;
- en cas d'anomalie imprévue : arrêt immédiat, preuves gardées, diagnostic présenté ;
- artefacts JSON horodatés dans `.vitest/audit-sweep-categories-optiona-<date>/` (hors Git) ;
- rapport daté dans `preuves/`.

## 5. En attente du GO d'exécution du chef

En particulier : validation du **nom de l'espace isolé** et du scénario de collision (5a/5b/5c).
Rien n'est exécuté avant ce GO.
