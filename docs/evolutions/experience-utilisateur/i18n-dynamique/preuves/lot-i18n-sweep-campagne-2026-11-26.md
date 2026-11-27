# Campagne i18n — sweep de migration sur l'émulateur (2026-11-26)

**Objet** : première exécution du sweep de migration i18n (`server/migrations/translationSweep.ts`,
commit `56ca076`) sur l'émulateur de développement, avec état de référence, rapport réel et
preuve d'idempotence. **Environnement confirmé : émulateur de développement/test local
(127.0.0.1:8080, projet `demo-chnawa-f1`) — jamais une production.**

## 1. Conditions

- Réchauffement par le shim temporaire `scripts/diagnostics/tmp-admin-cert-preload.cjs`
  (fichier temporaire jamais commité ; les chemins d'accès à vraies credentials sont
  intacts — la campagne utilise le motif commité `initializeApp({ projectId })`).
- Accès au magasin via l'adaptateur réel `createFirestoreStore` (même couche que le serveur).
- Script de campagne temporaire `scripts/diagnostics/tmp-i18n-sweep-campaign.ts`
  (jamais commité) : inventaire + image JSON de l'état de référence, sweep, relance.

## 2. Inventaire AVANT migration (état de référence archivé : `state-before.json`)

`recipes: 1 (r1 « Retour »), ingredients: 0, units: 0, countries: 0,
recipe_categories: 0, ingredient_categories: 0, unit_aliases: 0, unit_dimensions: 0,
ingredient_units: 0` — toutes les collections i18n (`recipe_translations`,
`recipe_step_translations`, `ingredient_translations`, `category_translations`,
`unit_translations`, `region_translations`, `languages`) **vides**.

C'est l'état réel laissé par la campagne Q2 (26/11) ; la base de production du chef
(118 ingrédients…) n'est **pas** concernée par cette campagne.

## 3. Exécution — rapport réel

| Exécution | rowsWritten | rowsSkipped | divergences | diffs | itemsWithDiffs | stepIdsAssigned | untaggedSteps |
|---|---|---|---|---|---|---|---|
| RUN 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| RUN 2 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |

- La ligne `recipe_translations/TRA_r1-fr` (nom « Retour ») — écrite par la campagne
  pendant la mise au point — est **sautée** aux deux exécutions (contenu identique, aucun
  bump de révision) : **idempotence démontrée sur les données réelles de l'émulateur**.
- Aucune divergence, aucune différence de vérification, aucune étape non étiquetée.
- La ligne existante a été **conservée verbatim** (aucune réécriture, aucune suppression).

## 4. Anomalie trouvée pendant la mise au point (et sa correction)

À la première mise au point, la 2e exécution signalait une **divergence fausse** sur
`TRA_r1-fr` : la comparaison canonique incluait le champ `id` du corps, que l'adaptateur
Firestore ne stocke pas (l'identifiant est la **clé** du document). Correction :
`canonical()` exclut désormais `id`, `revision` et `updated_at` (livre du magasin) —
la comparaison ne dépend plus de la représentation physique. **Correction commitée**
(`8648e0e`, autorisation du chef du 26/11) ; les tests unitaires sont verts (3/3).

## 5. Limites déclarées de la campagne

- **Périmètre de données mince** : une seule recette (nom seul, sans étapes ni
  description), aucun ingrédient, aucune unité, aucune catégorie, aucune région, aucun
  registre de langues. Le chemin recette/nom est exercé de bout en bout
  (extraction → écriture → convergence → vérification), mais **les chemins étapes,
  ingrédients, unités, catégories et régions ne sont pas exercés sur données réelles** —
  ils sont couverts par les tests unitaires du module (store mémoire, 3 tests).
- **Proposition soumise à revue** : une campagne complémentaire sur données semées
  (catalogue intégré : recettes + 118 ingrédients + registre d'unités M1) pour exercer
  tous les chemins sur l'émulateur, avant tout GO d'exécution sur les données réelles
  du chef. Aucune donnée n'a été semée pendant cette campagne sans instruction.
- Le **repli d'affichage ne copie jamais** : vérifié par test unitaire — une langue vide
  n'engendre aucune ligne (extraction) et la résolution retombe sur la langue de repli
  à la lecture, sans copie dans une autre langue.

## 6. Artefacts

- Sorties brutes : `.vitest/audit-i18n-sweep-2026-11-26/`
  (`state-before.json`, `state-sweep.json`, `report-run1.json`, `report-run2.json`).
- Rapport présent : ce fichier (nouveau, daté — aucune preuve antérieure écrasée).
- Statuts (échelle 5 dimensions) : code présent ✓ ; tests exécutés ✓ (unitaires 1 292) ;
  commité : module `56ca076`, correction du canonical en attente ; **livré : non**
  (l'exécution en production est une décision distincte).
