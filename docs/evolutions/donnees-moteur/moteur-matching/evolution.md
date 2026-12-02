# Moteur de matching (F3 — noyau, 6b, 6c)

> Ids : F3 (5a + 5c + 6b.1/3/4/5 + 6b.6 + 6b.8 + 6c), phases 5a–6c · Famille : donnees-moteur ·
> Statut : conception validée ; **corpus chef 🚩** ; implémentation non commencée ·
> Mise à jour : Étape C (21/11/2026)

## 1. Objectifs et périmètre

Reconstruction de l'analyse du moteur : frigo quantifié, allocation sans double consommation,
niveaux et verdicts honnêtes, explicabilité complète — le squelette actuel est **gardé**
(`filters → analysis → scoring → tiers → ranking`), l'analyse, le frigo et les conversions sont
**reconstruits**. Inclut le laboratoire (6b.8, D4) et la validation/bascule/retrait (6c).

## 2. Contexte et état initial

Limites mesurées du moteur actuel : quantités/unités ignorées, 3 statuts, aucune conversion, pas
d'incertitude, pas d'explicabilité. Chaque limite a sa réponse écrite (V12 § 9, transféré verbatim
dans `analyses/v12-partie-4-moteur.md`). En vigueur : `MatchingConfig` + `resolveMatchingConfig`,
scénarios du chef en base, deux listes séparées (`/recettes` = catalogue, `/suggestions` = moteur) —
renvoi `docs/solution/moteur-matching.md`.

Depuis le stock unifié (lot S1 du dossier `../stock-entrees-sync/`), le moteur reçoit un **seul
ensemble de présence** (plus de distinction frigo/placard). Deux écarts hérités de S1 sont portés à
l'arbitrage de la refonte — voir § 3 « Héritage du stock unifié (S1) » et décisions AR-S1-1 / AR-S1-2.

## 3. Fonctionnalités et règles métier

- **Précision prime** : la précision l'emporte sur la vitesse (jamais d'arrêt anticipé prématuré).
- Deux modes : **simple** (présence seule, jamais bloqué pour insuffisance) et **avancé** (quantités).
- 6 niveaux par ligne + 6 verdicts ; qualificatif « sous réserve » ; portions réduites (3 faisabilités).
- Allocation : entrée utilisée, restant, conversion, règle, manquant — piste de justification
  complète ; « une entrée, deux lignes » correct ; départages déterministes documentés.
- Laboratoire (D4) : un employé **non technique** crée, compare, simule, publie (portes) et
  comprend pourquoi une publication est bloquée — évalué sur l'autonomie réelle, pas sur les écrans.
- IA : **jamais décisionnelle, jamais payante par défaut** (V12 § 17) — règle en vigueur
  `docs/solution/produit.md`.

### Héritage du stock unifié (S1) — écarts F2 à arbitrer

Le lot S1 du stock unifié (`../stock-entrees-sync/`) **conserve volontairement** les deux
comportements décrits ci-dessous : ils sont **acceptés provisoirement** et ne constituent **pas**
des corrections à effectuer avant la clôture de S1. La distinction frigo/placard ne doit **pas**
être réintroduite pour reproduire artificiellement les résultats F2 ; tout arbitrage se fait
pendant la refonte du moteur, avec ses propres règles.

**AR-S1-1 — `present_used` compte les staples.** Comportement actuel (conservé par S1) : le
compteur `present_used` (`src/core/matching/analysis.ts`) compte **tout** élément présent du stock
unifié et couvert par la recette, **staples compris**. Sous F2, seules les correspondances issues de
la **liste frigo** comptaient ; un élément couvert par le placard ne comptait pas — le modèle unifié
ne peut plus faire cette distinction (et ne doit pas la réintroduire : AR-S1-1). Conséquences,
conservées à l'analyse :

- **Compteur** : plus élevé dès que des staples sont présents dans le stock. La comparaison F2
  avant/après S1 (baseline `diagnose-before.txt` vs `diagnose-after-s1.txt`) montre des **verdicts,
  scores, manquants et substitutions identiques** ; seul le compteur et l'ordre intra-tier changent.
- **Classement anti-gaspi** : le critère de classement `'fridgeUsed'` (chaîne stockée conservée dans
  `config.ts` / `ranking.ts`, pour compatibilité des configurations enregistrées) trie sur le champ
  réel `present_used` **au sein d'un tier** — les 2 paires ex-æquo de la baseline F2 (Tajine/
  Nwasser à 48 %, ordre interne des ideas à base de tomate) restent inversées ; aucun verdict de
  tier ne change (le tier dépend de `toBuy`/`keyAvailable`, pas du compteur).
- **Porte `usesStock = presentUsed > 0`** (`tiers.ts`) : une recette dont **seuls** les staples
  seraient présents passerait de « utilise le stock » à « non » — cas limite non exercé par la
  baseline F2, où les staples n'étaient que dans le placard.
- **Scénarios backoffice** : la vérification `kind: 'fridgeUsed'` (`scenarios.ts`) lit
  `present_used` — la sémantique du décompte inclut désormais les staples ; les scénarios existants
  seront réinitialisés pour le modèle cible (décision actée, dossier `../stock-entrees-sync/`).
- **Interface** : l'indice ideas-tier de `RecipeCard` (`present_used > 0`) suit le même décalage
  (présentationnel, cas limite identique).

Option candidate identifiée (sans présumer de la décision) : exclure les staples par rôle via
`getRole` / `STAPLE_INGREDIENT_IDS` (`src/core/catalog/roles.ts`) — le mécanisme existant du core
qui classe déjà `missingStaples`, sans liste parallèle ni `pantryStaples` ni compatibilité ; une
seule ligne dans `analysis.ts`. À arbitrer pendant la refonte (cohérence avec l'allocation
quantifiée 6b.4).

**AR-S1-2 — compartiment absent vs vide dans `indexStockEntries`.** F2 pré-ensemensait un
compartiment **vide explicite** pour chaque ingrédient épuisé (`indexed.set(id, [])`) ; S1 ne le
fait plus : un ingrédient épuisé est simplement **absent** de l'index. Équivalence fonctionnelle
vérifiée sur l'unique consommateur (`assessAvailability` lit `stock.get(id) ?? []` — compartiment
absent et compartiment vide sont indiscernables) ; l'attente de `quantitative.test.ts` a été
adaptée en conséquence (compartiment vide → absent). Sémantique à figer pendant la refonte.

**Preuves S1** : comparaison F2 avant/après archivée dans `../stock-entrees-sync/` (copie
`%TEMP%/chnawa-stock-backup/f2-baseline/`) ; suite de convergence du stock
(`server/routes/kitchenStockConvergence.test.ts`, projet `emulator`) : **8 tests passés / 4
sautés** — 4 scénarios × backends mémoire et SQLite, Firestore sauté proprement (réserve connue) ;
résultats propres à cette seule suite, distincts de l'ensemble de la lane emulator.

## 4. Décisions et arbitrages

| Id        | Décision                                                                                                                                                             | Statut                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| D1        | Wording niveau supérieur + CTA « Voir la recette »                                                                                                                   | ACQUISE (font foi)      |
| D2        | Bornes des niveaux maintenues ; réévaluation seulement avec le corpus 5a                                                                                             | ACQUISE                 |
| D-33/D-32 | Affichage substitutions (volet dédié : `../substitutions/`)                                                                                                          | ACQUISE                 |
| D-03/D-02 | Ingrédients de base / quantité à vérifier                                                                                                                            | OUVERTES 🚩             |
| AR-2      | Persistance des substitutions                                                                                                                                        | OUVERTE ⏳ (dossier F3) |
| AR-S1-1   | `present_used` du stock unifié compte les staples (comportement S1 conservé) — exclusion par rôle ou statu quo : à arbitrer pendant la refonte                       | OUVERTE ⏳ (dossier F3) |
| AR-S1-2   | `indexStockEntries` : pas de compartiment vide explicite pour les ingrédients épuisés (comportement S1 conservé) — sémantique absent/vide à figer pendant la refonte | OUVERTE ⏳ (dossier F3) |
| 🚩        | **Corpus du chef (fourniture)** — prérequis de réalisation, pas un arbitrage documentaire                                                                            | en attente              |

## 5. Architecture, contrats, modèles

`src/core/matching` pur (sans React ni stockage) ; entrées du frigo (F1) + conversions (F2) +
substitutions (volet dédié) alimentent l'allocation (6b.4) ; laboratoire branché sur le cycle de
vie des configurations (4.3) et les permissions `matching_settings` (3.x) ; correspondance détaillée
des travaux dans `docs/roadmap.md` § 4 (6b couvert par F1–F3 : 6b.1–6b.5, 6b.7a ; restent 6b.6, 6b.8,
re-validation sync, transpositions).

## 6. Dépendances

- **Prérequis** : F1 (livré), F2, corpus 5a ; 5c (conception) ; 2.8 (labo conçu) ; 4.3 ; 3.x.
- **Précision 1 (6b)** : la revalidation du sync sur SQL **précède** la transposition effective du
  modèle frigo.
- **Précision 2 (6b/6c)** : l'ancien et le nouveau moteur restent exécutables jusqu'à la fin de la
  comparaison 6b.6 ; **la bascule et le retrait relèvent de 6c**.
- **Débloque** : E3 complet, E4, résumés planning, 8.1/8.2 (différé).

## 7. Contraintes sécurité/performance

Budgets V12 § 15 (< 50 ms / < 600 ms / < 3 s par volume, < 60 µs par recette) ; seuils figés avant
6b.6 ; laboratoire : simulation individuelle < ~100 ms (à figer), bascule async au seuil mesuré.

## 8. Étapes de réalisation et critères d'acceptation

1. Corpus constitué et mesuré (5a.1–5a.3) — harnais réutilisable en 6b.
2. Stratégie d'allocation comparée (6b.1, 🚩 choix, départages déterministes).
3. Étapes moteur 6b.2–6b.5 (avec F2 et volet substitutions).
4. **6b.6** : double exécution ancien/nouveau sur le corpus validé — zéro faux positif en strict
   **sur le corpus** (jamais présenté comme une garantie hors corpus), 4 familles de mesures,
   budgets tenus, seuil asynchrone mesuré.
5. **6b.8** : laboratoire — critères fonctionnels vérifiés par tâches réelles + parité mobile.
6. **6c** : validation métier avec le chef (6c.1), bascule contrôlée (6c.2, repli possible),
   retrait de l'ancien moteur (6c.3).

## 9. Stratégie de tests

Harnais 5a.3 (reproductible) ; tests anti-double-consommation ; tests de sémantique ; double
exécution ; critères fonctionnels du laboratoire par tâches réelles.

## 10. Preuves disponibles

Aucune implémentation nouvelle. Conception : `analyses/v12-partie-4-moteur.md` (V12 § 9–17),
`analyses/plan17-section-9/11/13/14-*.md`. L'exigence extraite du plan V12 est aussi dans
`docs/solution/moteur-matching.md` (« Exigences permanentes du moteur », Étape B).

## 11. État réel d'avancement, points ouverts, prochaines étapes

Conception validée, non commencée. Bloquant principal : corpus chef 🚩 (fourniture). Ouverts :
AR-2, D-02/D-03, 🚩 choix de la stratégie (6b.1), seuil async (6b.6), bascule production (6c.2,
décision explicite du chef), **AR-S1-1 / AR-S1-2** (héritage du stock unifié S1 — écarts F2
acceptés provisoirement, arbitrage pendant la refonte ; voir § 3).

## 12. Provenance

V12 PARTIE IV (analyses/ verbatim) · plan 17 § 9/11/13/14 (analyses/ verbatim) · reorientation F3

- § 7 bis · registre dissous dans `docs/roadmap.md`. Sources transférées (extraits verbatim à étendue indiquée), puis supprimées au nettoyage autorisé après contrôle de non-perte.

Héritage du stock unifié S1 (02/12/2026) : dossier `../stock-entrees-sync/` (comparaison F2
avant/après archivée) + décision du chef (02/12/2026) — aucune correction du moteur dans S1 ;
AR-S1-1 / AR-S1-2 ouverts pour la refonte ; `docs/roadmap.md` non modifié.
