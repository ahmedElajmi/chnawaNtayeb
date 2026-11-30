# Analyse fonctionnelle — asymétrie « impossible vs exact » du moteur de disponibilité (chantier F2-C, 28/11/2026)

**Objet** : matrice de cas de l'assessment de disponibilité (`assessAvailabilityItem`,
`src/core/kitchen/availability.ts` — read from `feature-conversion-engine-tests` @ `aa14f5a`),
répondant à la demande d'analyse fonctionnelle du chef (GO 28/11). **Analyse seule : aucun
comportement modifié, aucun commit.** Objectif du chef : « éviter qu'une conversion impossible
masque à tort une couverture exacte, mais ne jamais déclarer une disponibilité confirmée lorsqu'une
contribution inconnue peut changer la conclusion ».

## 1. Règles en vigueur (constat, garanties déjà validées)

Le moteur énonce quatre conclusions jamais fusionnées (doc d'en-tête, chef-validé) :
`confirmed` / `estimated` / `insufficient-demonstrated` / `indeterminate`. Garanties actuelles
(testées, `availability.test.ts`) :

- **Non-bornes** : une estimation et une quantité inconnue ne démontrent **jamais** une
  insuffisance ; seules les conversions exactes et l'absence/exhaustion explicites le peuvent.
- **C2** : une conversion impossible est `indeterminate`, jamais « missing » (test du 125).
- **Somme séparée** : `exactSum` (seule somme pouvant prouver) vs `estimatedSum` (indicative).
- **Présence seulement** : un besoin sans quantité est `confirmed` par la présence ; un
  ingrédient sans unité de référence reste hors quantitatif (`quantitative-not-allowed`).

## 2. Le point d'asymétrie (constat précis)

Dans `assessAvailabilityItem`, le test `if (impossible)` court-circuite **avant** les tests de
couverture : **toute** entrée impossible, même une seule, même face à une somme exacte déjà
supérieure au besoin, force `indeterminate / conversion-impossible`. Or une entrée impossible est
une quantité **connue en stock mais non convertible** vers l'unité du besoin : son apport réel est
inconnu et ne peut **qu'ajouter** du stock, jamais le retirer. Conséquences :

| Situation | Comportement actuel | Analyse |
|---|---|---|
| Somme exacte ≥ besoin + une entrée impossible | `indeterminate` | **Masque à tort une couverture prouvée** (défaut — le sens qui préoccupe le chef) |
| Somme exacte < besoin + entrée impossible | `indeterminate` | **Correct** : l'apport inconnu de l'entrée peut couvrir — dire « missing » serait faux (règle non-bornes, déjà C2) |

L'asymétrie est donc **réelle mais unidirectionnelle** : le court-circuit protège correctement
contre les faux « missing », mais il ôte au verdict la précision honnête « couverture exacte
prouvée » quand elle est démontrable. La clause du chef « jamais confirmé quand une contribution
inconnue peut changer la conclusion » reste satisfaite : une contribution inconnue (présence seule
ou impossible) ne peut qu'ajouter du stock — elle ne peut **jamais** invalider une couverture
exacte déjà prouvée ; elle interdit en revanche (correctement) toute conclusion d'insuffisance.

## 3. Matrice de cas (données d'entrée → résultats)

Conventions : besoin = ingrédient non facultatif de la recette (quantité `quantity_base` +
unité) ; stock = entrées actives de l'ingrédient ; contexte = unité de référence + équivalences
de l'ingrédient (`ingredient_units`). Statuts : ✅ conforme / ⚠️ écart (arbitrage).

| # | Cas | Données d'entrée | Moteur actuel | Attendu fonctionnel | Statut |
|---|---|---|---|---|---|
| 1 | Exacte suffisante + contribution impossible | besoin 1 kg ; stock 2 kg (exact) + 1 pièce (unité comptée, non convertible) | `indeterminate / conversion-impossible` | `confirmed / exact-sufficient` — la couverture exacte est prouvée ; l'entrée impossible ne peut qu'ajouter | ⚠️ écart |
| 2 | Plusieurs contributions exactes couvrent | besoin 0,5 kg ; stock 0,3 kg + 200 g (exact) | `confirmed / exact-sufficient`, `exactSum` = 0,5 | idem | ✅ |
| 3 | Estimée + exactes (couverture approchée) | besoin 1 kg ; stock 400 g exact + 0,5 kg équivalence `estimated` (somme 0,9 ≥ 1 — ex. 0,4 + 0,7 estimé) | `estimated / estimated-sufficient` (`exactSum`, `estimatedSum` séparés) | idem — l'approximation est **dans le verdict**, jamais silencieuse | ✅ |
| 4 | Exacte suffisante + estimée en plus | besoin 0,5 kg ; stock 0,6 kg exact + estimation | `confirmed / exact-sufficient` | idem — l'inconnu/approx ne peut qu'ajouter | ✅ |
| 5 | Contribution inconnue (présence seule) + exacte insuffisante | besoin 1 kg ; stock 200 g exact + 1 entrée sans quantité | `indeterminate / stock-without-quantity` | idem — **jamais** `insufficient-demonstrated` (règle non-bornes) | ✅ |
| 6 | Contribution impossible + exacte insuffisante | besoin 10 kg ; stock 2 kg exact + 3 pièces (impossibles) | `indeterminate / conversion-impossible` | idem — l'apport des 3 pièces est inconnu, peut couvrir ; « missing » serait faux | ✅ |
| 7 | Impossible + exacte insuffisante + estimée couvrante | besoin 1 kg ; stock 0,2 kg exact + 0,9 kg estimé + 1 pièce impossible | `indeterminate / conversion-impossible` | `estimated / estimated-sufficient` — l'estimation marque la couverture ; l'entrée impossible ne peut qu'ajouter | ⚠️ écart (même racine que 1) |
| 8 | Besoin en unité non convertible (c.à.s sans facteur) | besoin 2 c.à.s ; stock quelconque avec quantités | toutes les conversions vers `c.à.s` impossibles → `indeterminate / conversion-impossible` | idem — honnêteté : incomparable tant que le facteur n'est pas déclaré (arbitrage cuillères en cours, chantier B) | ✅ |
| 9 | Contexte absent (pas d'unité de référence) | ingrédient sans `conversion_reference_unit_id` | `indeterminate / quantitative-not-allowed` (présence seulement) | idem — rien n'est jamais inventé (CT-A1) | ✅ |
| 10 | Besoin lui-même sans quantité (présence seule) | ligne de recette sans quantité | `confirmed / need-without-quantity` | idem — la présence suffit à la présence | ✅ |
| 11 | Mode emplacement (`fridge` / `pantry`) | entrée en placard, verdict demandé sur frigo | entrée exclue → `insufficient-demonstrated / absent` si rien dans l'emplacement ; entrées **sans** emplacement connues conservées dans tout mode | idem — décision de l'appelant ; l'ambigu ne produit jamais de faux « absent » | ✅ |
| 12 | Exhaustion explicite | ingrédient marqué épuisé | `insufficient-demonstrated / exhausted` même si des entrées traînent | idem — le stock (pas les entrées) fait foi | ✅ |
| 13 | Confirmé malgré contributions inconnues présentes | besoin 0,5 kg ; stock 1,2 kg exact + 1 présence seule | `confirmed / exact-sufficient` | idem — la clause du chef est satisfaite : l'inconnu ne peut pas changer la conclusion | ✅ |

**Bilan** : 11/13 cas conformes (garanties honnêtes tenues dans les deux sens sensibles :
jamais de faux « missing », jamais de confirmé sur de l'approximatif ou de l'inconnu) ;
**2 écarts (cas 1 et 7, même racine)** — le court-circuit `impossible` masque une conclusion
honnête **plus précise** (confirmée ou estimée) que l'état actuel ne le permet, sans jamais
produire de conclusion fausse.

## 4. Proposition d'orientation (pour arbitrage — **aucune modification à ce stade**)

Déplacer le test « impossible » **après** les tests de couverture : la somme exacte ≥ besoin
reste `confirmed` (cas 1) ; l'exact+estimé ≥ besoin reste `estimated` (cas 7) ; à défaut de
couverture, `impossible` redevient `indeterminate / conversion-impossible` (cas 5, 6, 8 inchangés).
La règle C2 « impossible jamais missing » est préservée (l'insuffisance reste inaccessible dès
qu'une entrée impossible existe). Garantie conservée : toute entrée impossible est un apport
inconnu — elle ne peut qu'ajouter, donc elle ne peut invalider ni une couverture prouvée ni une
approximation marquée. Impact attendu : tests du 125 à mettre à jour (le cas testé n'a pas de
couverture exacte suffisante — son verdict resterait `indeterminate`) ; aucun changement de tier
(la logique des tiers reste basée présence).

Si le chef préfère la lecture conservatrice stricte (« toute entrée non comparable voile toute
conclusion quantitative »), l'état actuel est défendable : il ne ment jamais, il dit seulement
moins. La décision porte sur la **précision honnête** (cas 1/7) vs la **prudence maximale**.

## 5. Correction appliquée (GO du chef, 28/11 — deuxième tour)

Le chef a GOé la proposition § 4. **Correction appliquée dans ce worktree
(`docs/f2-coherence-audit`), sur la version commitée de `src/core/kitchen/availability.ts`
(@ `9600c71`) — non commitée à ce stade, périmètre technique présenté séparément.**

Comportement final (ordre des vérifications) :

1. absence/explicitement épuisé → `insufficient-demonstrated` (inchangé) ;
2. besoin sans quantité → `confirmed / need-without-quantity` (inchangé) ;
3. quantitatif interdit (pas de référence) → `indeterminate / quantitative-not-allowed`
   (inchangé) ;
4. **somme exacte ≥ besoin → `confirmed / exact-sufficient`, même en présence d'entrées
   impossibles ou inconnues** (l'apport d'une entrée impossible — quantité connue en stock,
   conversion impossible — ne peut qu'ajouter du stock) ;
5. **exact + estimé ≥ besoin → `estimated / estimated-sufficient`, même en présence d'entrées
   impossibles** (l'approximation marque la couverture, jamais silencieuse) ;
6. à défaut de couverture : **impossible → `indeterminate / conversion-impossible`** (C2
   préservé — dire « missing » serait faux, l'apport est inconnu) ;
7. puis inconnu (présence seule) → `indeterminate / stock-without-quantity` (inchangé) ;
8. puis estimation insuffisante → `indeterminate / estimated-insufficient` (inchangé) ;
9. sinon → `insufficient-demonstrated / exact-insufficient` (inchangé — seul le chemin où
   rien d'inconnu ne peut couvrir).

Garanties conservées, vérifiées par tests : pas de `confirmed` sur une couverture estimée
seule ; pas de faux `insufficient-demonstrated` en présence d'une contribution impossible ou
inconnue ; sommes exactes et estimées séparées (`exactSum` seule peut prouver) ; les modes
(emplacement, exhaustion) et la porte CT-A1 inchangés.

**Cas 11–12 de la matrice (modes d'emplacement)** : ils dépendent du refactor « mode »
**non commité du chantier C** (worktree `feature-conversion-engine-tests`, travail en cours) —
non présents dans la version commitée corrigée ici. Le même réordonnancement devra être
appliqué sur la version de C lorsqu'elle sera intégrée (l'ordre des vérifications y est
identique) ; ce point est signalé au chef dans la présentation du périmètre technique.

**Preuves de tests (28/11, ce worktree)** : voie unitaire complète
`npx vitest run --project unit` — **1 358 passés / 7 ignorés / 1 échec préexistant**
(`unitAliasesRemoval.test.ts`, artefact `.vitest/audit-unit-aliases-2026-11-27/` absent de ce
worktree — échec connu, chantier propriétaire, hors périmètre). Tests ajoutés : 9 tests de la
matrice (cas 1, 2, 3, 4, 5, 6, 7, 8, 13) dans `availability.test.ts` — les cas 9, 10 et la
converge d'agrégation étaient déjà couverts ; aucun test existant modifié dans sa sémantique
(le test C2 du 125 reste vert — sa situation n'a pas de couverture suffisante).

## 6. Statuts (échelle 5 dimensions)

| Dimension | Statut |
|---|---|
| Décision acceptée | GO d'analyse (1er tour) puis GO d'application (2e tour) du chef 28/11 |
| Code présent | OUI — correction + tests dans ce worktree, **non commités** (périmètre présenté séparément) |
| Tests exécutés | OUI — voie unitaire 1 358/7/1 préexistant (28/11) |
| Code commité | NON — en attente de la validation du périmètre technique par le chef |
| Fonctionnalité livrée | NON — aucune donnée métier modifiée, aucun déploiement |
