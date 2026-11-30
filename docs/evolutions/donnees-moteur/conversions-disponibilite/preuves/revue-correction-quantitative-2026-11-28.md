# Revue de la correction quantitative — rapport daté (28/11/2026, 21:11)

**Objet** : revue demandée par le chef avant tout commit — diffs exacts des deux fichiers
dans les arbres C et D, différence entre les deux corrections, preuve de la reprise de l'unité
de la ligne stockée, tests couvrant la forme réellement persistée, effets sur les autres
chemins, absence de régression. **Aucun commit** (le chef validera le périmètre).

## 1. Le changement lui-même (identique dans les deux arbres)

Quatre lignes de code dans `src/core/matching/quantitative.ts` :

```diff
-const asEquivalence = (raw: EngineEquivalence): IngredientEquivalence | null => {
-  const unitId = raw.unitId ?? raw.unit_id;
+const asEquivalence = (raw: EngineEquivalence, rowUnitId?: string): IngredientEquivalence | null => {
+  const unitId = raw.unitId ?? raw.unit_id ?? rowUnitId;
```

```diff
-    const equivalence = doc.equivalence ? asEquivalence(doc.equivalence) : null;
+    const equivalence = doc.equivalence ? asEquivalence(doc.equivalence, doc.unit_id) : null;
```

plus un commentaire de provenance (constat de la répétition T1/T2). **C'est tout** : un
paramètre optionnel en repli, un point d'appel qui transmet `doc.unit_id`.

## 2. Cause du défaut (pourquoi ce repli est nécessaire)

La forme **stockée** d'une ligne `ingredient_units` (`parseStoredIngredientUnit`, prouvée par
relecture dans la répétition) est :

```json
{ "ingredient_id": "ing_oeuf", "unit_id": "piece",
  "equivalence": { "reference_units_per_unit": 60, "accuracy": "estimated" } }
```

L'unité vit au niveau de la **ligne** (`doc.unit_id`) ; l'objet `equivalence` n'a **jamais**
de clé d'unité. L'ancien `asEquivalence` ne lisait l'unité que dans l'objet équivalence
(`raw.unitId ?? raw.unit_id`) : pour toute ligne réelle, `unitId` était `undefined` →
l'équivalence était **silencieusement rejetée** (retour `null`) → conversion spécifique
`impossible/no-equivalence`, disponibilité `indeterminate`. Défaut **latent** (aucun appelant
de production ne fournit encore `unitDocs` au moteur) et **non couvert** : les lignes de test
des lots antérieurs embarquaient `unit_id` **dans** l'objet équivalence — une forme que le
stockage réel ne produit jamais.

## 3. Preuve que l'unité est bien reprise depuis la ligne stockée

Trois niveaux de preuve, tous datés du 28/11 :

1. **Test unitaire de la forme stockée réelle** (`quantitative.test.ts`, présent dans les
   deux arbres, vert dans les deux) : une ligne avec l'unité au niveau de la ligne et une
   équivalence **sans** clé d'unité produit le contexte attendu —
   `equivalences: [{ unitId: 'piece', referenceUnitsPerUnit: 60, accuracy: 'estimated' }]`.
2. **Diagnostic avant/après** (probe isolée, répétition) : la même ligne de forme stockée,
   passée à `buildConversionContexts`, donnait `equivalences: []` **avant** la correction et
   le contexte complet **après** ; `convertWithIngredient(3, 'piece', 'g')` passait de
   `impossible/no-equivalence` à un verdict porté.
3. **Répétition de bout en bout** (`t1t2-repetition-2026-11-28.md`) : la ligne réellement
   écrite dans l'émulateur puis relue par `parseStoredIngredientUnit` est convertie par le
   moteur — verdict œuf `estimated/estimated-sufficient` (besoin 2 pièces, stock 180 g).

## 4. Tests couvrant la forme réellement persistée

- Nouveau test `a STORED row shape (unit at the row level) keeps its equivalence` — la forme
  exacte de `parseStoredIngredientUnit`, dans les **deux** arbres (même texte).
- Les tests antérieurs restent verts sans modification (les formes camelCase et
  `unit_id`-dans-l'objet restent acceptées — compatibilité ascendante préservée).
- Le test « invalid equivalence row » (facteur négatif) confirme qu'aucune invention :
  l'équivalence invalide reste rejetée, la ligne reste autorisée en présence seule.

## 5. Effets sur les autres chemins — périmètre exact

- `asEquivalence` n'a **qu'un seul appelant** : `ingredientConversionContextOf`
  (vérifié par grep dans les deux arbres — aucune autre occurrence).
- `ingredientConversionContextOf` n'a **qu'un seul appelant** : `buildConversionContexts`.
- Les chemins **identity / standard / text** de la conversion sont **intacts** (aucune ligne
  touchée) ; le chemin **specific** gagne uniquement les équivalences réelles qu'il perdait.
- `assessAvailability` (verdicts, statuts, couverture exacte-avant-impossible de la matrice C)
  est **intact** — la correction ne touche que la résolution du contexte en amont.
- Comportement en l'absence de repli utile : identique à l'ancien (le paramètre est optionnel ;
  les formes camelCase/objet continuent de fonctionner).

## 6. Différence C / D

- **La correction elle-même : identique au caractère près** (même signature, même repli, même
  point d'appel, même commentaire, même test) — vérifié par diff des diffs : seuls les
  décalages de hunks diffèrent (les fichiers de base ne sont pas au même état de lot).
- **Les fichiers de base diffèrent** : C porte le lot F2-C (commit `5176021`, modes de
  localisation de stock : `StockLocation`, paramètre `mode` de `indexStockEntries` /
  `assessRecipeAvailability` + 2 tests de mode) — D est à la base `aa14f5a` sur ce fichier.
  Cette différence est **antérieure à la correction** et n'appartient pas à son périmètre.
- **Comportement final vérifié identique** sur tout ce que la correction touche : la résolution
  du contexte et les verdicts (`confirmed / estimated / insufficient-demonstrated /
  indeterminate`) sont identiques dans les deux arbres (mêmes suites vertes, mêmes verdicts de
  répétition).

## 7. Absence de régression (suites fraîches du 28/11, 21:11)

| Arbre | Unitaire | Émulateur | tsc |
|---|---|---|---|
| C (`feature-conversion-engine-tests`) | 1371 passés / 1 échec préexistant (`unitAliasesRemoval`, artefact absent) / 7 sautés | 54/54 | 1 erreur (DT-01 gelée) |
| D (`docs/f2-coherence-audit`) | 1359 passés / même échec préexistant / 7 sautés | 54/54 | 1 erreur (DT-01) |

Le +1 test par arbre = le nouveau test de forme stockée. Aucun autre changement de comptage.

## 8. Diff exact complet (D — l'arbre de la répétition)

```diff
diff --git a/src/core/matching/quantitative.ts b/src/core/matching/quantitative.ts
@@ -38,8 +38,12 @@ export interface EngineStockEntry {
-const asEquivalence = (raw: EngineEquivalence): IngredientEquivalence | null => {
-  const unitId = raw.unitId ?? raw.unit_id;
+// T1/T2 rehearsal finding (chef GO 28/11): the STORED row shape carries the unit at the ROW
+// level (`doc.unit_id`) — the equivalence object itself never has one. The fallback inherits
+// the row's unit so real storage rows are never silently dropped (tests used a shape real
+// rows never produce; the gap was latent: no caller supplies unitDocs yet).
+const asEquivalence = (raw: EngineEquivalence, rowUnitId?: string): IngredientEquivalence | null => {
+  const unitId = raw.unitId ?? raw.unit_id ?? rowUnitId;
@@ -61,7 +65,7 @@ export function ingredientConversionContextOf(
-    const equivalence = doc.equivalence ? asEquivalence(doc.equivalence) : null;
+    const equivalence = doc.equivalence ? asEquivalence(doc.equivalence, doc.unit_id) : null;

diff --git a/src/core/matching/quantitative.test.ts b/src/core/matching/quantitative.test.ts
@@ -74,6 +74,22 @@ describe('ingredientConversionContextOf', () => {
+  it('a STORED row shape (unit at the row level) keeps its equivalence — the T1/T2 rehearsal finding', () => {
+    const docs: EngineUnitDoc[] = [
+      {
+        ingredient_id: 'ing_a',
+        unit_id: 'piece',
+        equivalence: { reference_units_per_unit: 60, accuracy: 'estimated' } as unknown as EngineUnitDoc['equivalence'],
+      },
+    ];
+    const context = ingredientConversionContextOf(ingredient('ing_a', 'g'), docs);
+    expect(context?.equivalences).toEqual([{ unitId: 'piece', referenceUnitsPerUnit: 60, accuracy: 'estimated' }]);
+    expect(context?.allowedUnitIds).toEqual(['piece']);
+  });
```

Le diff C est **identique** (mêmes lignes ±, décalages de hunks différents). Diff complet
conservé : section 8 ci-dessus fait foi ; les deux diffs bruts sont régénérables par
`git diff src/core/matching/quantitative.ts src/core/matching/quantitative.test.ts` dans
chaque arbre.

## 9. Périmètre de commit recommandé (à valider par le chef)

- **Commit sur C uniquement** : `src/core/matching/quantitative.ts` +
  `src/core/matching/quantitative.test.ts` (2 fichiers, hors des 33 B2-bis). C est
  l'arbre autoritaire du moteur ; à l'intégration, D recevra le fichier corrigé par C **sans
  conflit** (le `quantitative.ts` de D est propre à sa base).
- **Ne PAS commiter la correction dans D** : la garder comme correctif de travail
  (documenté) pour que la répétition T1/T2 reste relançable dans D ; un commit identique des
  deux côtés créerait un conflit de fusion à l'intégration. Alternative (au choix du chef) :
  commit D aussi, au prix d'une résolution de fusion explicite à T8.
- **Message proposé** : `fix(f2): inherit the row unit when the stored equivalence omits it
  (T1/T2 rehearsal finding)`.
- Les modifications documentaires (dossier D2, § 11.23, rapports) restent **hors** de ce
  commit (commit documentaire séparé, préférence du chef).

## 10. Statuts (échelle à 5 dimensions)

- Décision acceptée : revue demandée et exécutée ✓ ; commit : **en attente du GO**.
- Code présent : ✓ (lu dans les deux arbres).
- Tests exécutés : ✓ (21:11, comptages du § 7).
- Code commité : ✗ (aucun commit).
- Fonctionnalité livrée : ✗.
