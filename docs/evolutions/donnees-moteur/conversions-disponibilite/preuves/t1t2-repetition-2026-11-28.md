# Répétition T1/T2 sur émulateur — rapport daté (28/11/2026)

**Objet** : validation des procédures T1 (références d'ingrédient) et T2 (équivalences
`ingredient_units`) par répétition complète sur un espace émulateur isolé et jetable,
**sans aucune écriture en base réelle** (consigne du chef du 28/11 : répétition autorisée,
application suspendue).

## Conditions d'exécution

- **Date / heure** : 28/11/2026, ~20:00 (fin de course `rehearsal-OK.json` : 20:00:28).
- **Code** : arbres de travail D (`docs/f2-coherence-audit`, HEAD 05c2f03 + correction
  quantitative non commitée) et C (`feature/conversion-engine-tests`, HEAD f0fdae8 + même
  correction non commitée) ; émulateur Firestore local `127.0.0.1:8080` exclusivement.
- **Espace** : `demo-chnawa-f2-conversions-rehearsal` (pin forcé par garde de script : hôte
  local uniquement, projet différent des espaces de référence).
- **Espaces de référence** : relu en lecture seule en fin de course ; inventaire
  `demo-chnawa-f1` inchangé (`35 unités, 2 dimensions, 35 traductions, 37 migration ids,
  1 recette d'origine`). Espace `demo-chnawa-f2-m4-legacy` non touché (aucune écriture).
- **Données d'amorçage** : registre validé (35 unités + 2 dimensions, seed puis M4) + 4
  ingrédients de test (poulet kg, œuf pièce, lait L, farine kg) ; **aucune donnée réelle**.
- **Valeurs d'équivalence** : étiquetées « REHEARSAL TEST VALUE — never a business decision »
  dans la note de la ligne ; jamais une décision métier.

## Résultats

| Étape | Contenu | Résultat |
|---|---|---|
| 1 | Espace vide au départ | ✓ |
| 2 | Registre 35 unités + 2 dimensions (seed puis M4), compteurs validés | ✓ |
| 3 | 4 ingrédients de test écrits sans référence | ✓ |
| 4 | **T1** : 4 références écrites (put entier), relues, validées `parseStoredIngredient` | ✓ |
| 5 | **T2** : équivalence `iu_ing_oeuf_piece` (1 pièce ≈ 60 g, estimated, étiquetée) écrite, relue, validée `parseStoredIngredientUnit` | ✓ |
| 6 | Moteur (`assessAvailabilityItem` + `buildConversionContexts`) : 3 verdicts réels | ✓ |
| 7 | Espaces de référence intacts (lecture seule) | ✓ |

Verdicts du moteur (sortie brute `engine-verdicts.json`) :

| Ingrédient | Besoin | Stock | Verdict | Raison |
|---|---|---|---|---|
| lait | 1 L | 1,5 L | `confirmed` | `exact-sufficient` |
| œuf | 2 pièces | 180 g | `estimated` | `estimated-sufficient` |
| farine | 1 kg | 500 g | `insufficient-demonstrated` | `exact-insufficient` |

Les trois statuts attendus, jamais de fausse précision, jamais d'inversion exact/estimé.

## Constats de procédure (matière pour D2 et les procédures réelles)

1. **Référence comptée = comparaison identique exacte** : une équivalence pièce→pièce est une
   identité, écartée à raison par le moteur. Schéma D2 réel pour une unité d'achat comptée :
   **référence de masse (g) + équivalence pièce→g estimée** ; les valeurs D2 s'expriment dans
   l'unité de référence de l'ingrédient.
2. **Le contexte du moteur doit être construit par `buildConversionContexts`** : la forme
   stockée met l'unité au niveau de la ligne (`doc.unit_id`) ; un contexte assemblé à la main
   avec l'équivalence brute perd silencieusement l'équivalence.

## Défaut d'intégration trouvé et corrigé

`ingredientConversionContextOf`/`asEquivalence` lisait l'unité **dans l'objet équivalence**
(`equivalence.unitId ?? equivalence.unit_id`) — clé que les lignes stockées réelles n'ont
jamais : **toute équivalence réelle était silencieusement perdue** (conversion spécifique →
`impossible/no-equivalence`, disponibilité → `indeterminate`). Défaut **latent** (aucun
appelant de production ne fournit encore `unitDocs`) et **non couvert** (les lignes de test
embarquaient `unit_id` dans l'objet équivalence, forme jamais produite par le stockage réel).

**Correction** : unité de la ligne passée en repli à `asEquivalence` + test de la forme
stockée réelle (`src/core/matching/quantitative.ts` + `.test.ts`, **non commités**, appliqués
dans les deux arbres D et C ; commit sous périmètre et GO distincts).

## Contrôles après correction

| Arbre | Unitaire | Émulateur | tsc |
|---|---|---|---|
| D (`docs/f2-coherence-audit`) | 1359 passés / 1 échec préexistant (`unitAliasesRemoval`) / 7 sautés | 54/54 | 1 erreur (DT-01 gelée) |
| C (`feature/conversion-engine-tests`) | 1371 passés / même échec préexistant / 7 sautés | 54/54 | 1 erreur (DT-01) |

Anomalie sans impact : un lancement **mono-fichier** de `firestoreStore.test.ts` (C) a échoué
une fois (`Transaction is invalid or closed`), non reproductible ensuite (2 relances C vertes,
D vert) — raté intermittent de l'émulateur, sans relation avec la correction du core ; suites
complètes 54/54 sur les deux arbres.

## Artefacts

- Sorties brutes : `.vitest/audit-t1t2-rehearsal-2026-11-28/` (`t1-report.json`,
  `t2-report.json`, `engine-verdicts.json`, `rehearsal-OK.json`, script `t1t2-rehearsal.ts`).
- Le script est relançable (mode reprise `REHEARSAL_RESUME=1` après le premier amorçage) ;
  l'espace répétition reste jetable (registre + 4 ingrédients + 1 équivalence étiquetée).

## Statuts (échelle à 5 dimensions)

- Décision acceptée (répétition sans application réelle) : ✓ GO du chef 28/11.
- Code présent (correction quantitative + script de répétition) : ✓ (lu dans l'arbre, non
  commité).
- Tests exécutés : ✓ (comptages du tableau ci-dessus, datés du 28/11).
- Code commité : ✗ — en attente de périmètre et GO distincts.
- Fonctionnalité livrée : ✗ (aucun environnement nommé).

## Complément du 28/11 (soir) — revue de la correction (demande du chef)

Revue exécutée sans commit (rapport distinct : `revue-correction-quantitative-2026-11-28.md`) :

- **Diffs exacts** : la correction est **identique au caractère près** dans les deux arbres
  (un paramètre optionnel `rowUnitId` en repli dans `asEquivalence` + transmission de
  `doc.unit_id` au point d'appel + commentaire de provenance + le même test de forme stockée).
- **Différence C/D** : uniquement l'état de base des fichiers (C porte le lot F2-C, modes de
  localisation de stock, commit `5176021` — hors périmètre de la correction). Comportement
  final identique sur tout ce que la correction touche.
- **Preuve de la reprise d'unité** : test unitaire de la forme stockée (vert dans les deux
  arbres), probe avant/après (`equivalences: []` → contexte complet), verdicts réels de la
  répétition.
- **Périmètre d'effet** : `asEquivalence` → `ingredientConversionContextOf` →
  `buildConversionContexts` (chaîne à appel unique, vérifiée par grep) ; chemins
  identity/standard/text et `assessAvailability` intacts.
- **Suites fraîches 21:11** : C 1371 ✓ / D 1359 ✓ (+1 test chacun), émulateur 54/54 des deux
  côtés, tsc 1 erreur gelée (DT-01) — aucune régression.
- **Périmètre de commit recommandé** : commit sur **C uniquement** (2 fichiers) ; la
  correction D reste un correctif de travail documenté pour permettre la relance de la
  répétition et éviter un conflit de fusion à l'intégration (alternative possible : commit D
  aussi, résolution explicite à T8). Message proposé : `fix(f2): inherit the row unit when
  the stored equivalence omits it (T1/T2 rehearsal finding)`. Commit documentaire séparé.

Le défaut (cause, correction, tests, statut non commité) est tracé dans `evolution.md`
§ 11.23 (complément revue).
