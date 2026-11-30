# Campagne de marquage — 328 traductions de régions historiques (27/11)

**Espace** : émulateur `demo-chnawa-i18n-sweep` uniquement (garde « refus hors
émulateur »). **GO limité du chef** : marquage des 328 documents du dump, aucune
purge physique. Preuves : `marker-campaign.json` (+ dump et préflight antérieurs).

## 1. Pré-contrôles RUN1 (exécutés et passés avant écriture)

- Dump recompéré aux données actuelles : **328/328 correspondances exactes**.
- Aucun document supplémentaire pour les 164 ids (328 attendus, 328 trouvés).

## 2. RUN1 — marquage

- **328/328 documents marqués** (`deleted: true`), chacun ne différant de l'original
  que par `deleted` (+ `revision` technique de réécriture — attendue).
- Aucune écriture hors des 328 ids listés dans le dump (la boucle n'écrit que les
  clés du dump) ; aucune collection protégée écrite.

## 3. Anomalie RUN2 — documentée honnêtement (traçabilité des compteurs)

RUN2 a **jeté un STOP** avant toute écriture : sa pré-vérification comparait les
documents marqués au dump sans tolérer le bump de `revision` — un défaut du contrôle
(corrige en RUN3). Conséquence : le STOP n'a pas interrompu des écritures (RUN1 était
déjà terminé) ; aucune écriture supplémentaire n'a eu lieu après RUN1.

## 4. RUN3 — idempotence et cohérence (contrôle corrigé)

- **328/328** documents marqués conformes (dump + `deleted`, `revision` technique).
- **Écritures supplémentaires : 0** (2ᵉ passage = 0 écriture — idempotence démontrée).

## 5. Comparaisons des collections protégées — deux contrôles réconciliés

Référence de comparaison : copie de **pré-campagne** créée pendant l'essai de
restauration dans le projet isolé.

**Contrôle 1 — `protectedCollectionsStable` (hachage FULL-BYTE)** : tous champs
comparés (y compris `revision`), empreinte entière par collection, état
post-campagne vs copie de référence. `false` pour countries, recipes, ingredients,
recipe/ingredient_translations, ingredient_categories : **chaque divergence détaillée
est portée par le champ `revision` uniquement** (comptes : countries 35, recipes 119,
ingredients 118, recipe_translations 357, ingredient_translations 354,
ingredient_categories 9 — **0 autre champ**). Cause : la copie de référence a elle-même
incrémenté les révisions lors de sa création (`put` de copie) — artefact technique de
la référence, **pas une modification de campagne**.

**Contrôle 2 — comparaison de CONTENU (hors `revision`)** : mêmes références ;
**0 divergence de contenu** sur les collections couvertes. `true` signifie donc :
contenus identiques, seules les révisions techniques de la copie diffèrent.

| Collection | Couverture | Divergences de contenu | Révisions seules |
|---|---|---|---|
| countries (IT/ML inclus) | réf. | **0** | 35 |
| recipes / ingredients | réf. | **0** | 119 / 118 |
| recipe_translations / ingredient_translations | réf. | **0** | 357 / 354 |
| ingredient_categories | réf. | **0** | 9 |
| migration_region_ids | réf. | **0** | 0 |
| `region_translations` | réf. partielle | 328 × champ `deleted` (périmètre, attendu) ; 1 878 hors périmètre **sans référence** (preuve par le code + `extraScopeDeletes: 0`) | — |
| recipe_categories, languages, matching_settings, addresses, users, profiles, kitchen, planner, grocery_lists, review_workspaces | **vides** dans l'espace (0 document) | stables par vacuité | — |
| category_translations (36), unit_translations (35), migration_unit_ids (1) | **non copiées** dans la référence | non vérifiables contre la référence — **limite documentée** ; aucune écriture du code ne les cible | — |

Inventaire exhaustif et preuves champ par champ : `reconciliation.json` + section
`reconciliation` de `marker-campaign.json`.

## 6. Empreintes disponibles

- Contrôle 1 (full-byte, avant/après campagne) : valeurs dans `marker-campaign.json`
  (`protectedCollectionsStable`) — interprétées à la lumière du contrôle 2.
- Contrôle 2 (contenu, par document et par champ) : `reconciliation.json`.

## 7. État post-marquage

- `marked: 328` — `unmarked (périmètre): 0` — `extraScopeDeletes: 0`.
- `countries.{regions}` : intacts (comparaison contenu 0 divergence).
- `migration_region_ids` : **conservé intégralement** (0 divergence).
- 10 identifiants IT/ML : intacts.
- **Purge physique : NON exécutée** — en attente de l'examen de ce rapport et d'une
  autorisation séparée.

## 8. Scripts et artefacts

Scripts temporaires supprimés après campagne ; preuves conservées dans
`.vitest/audit-region-orphans-2026-11-27/` (`marker-campaign.json` complété).
