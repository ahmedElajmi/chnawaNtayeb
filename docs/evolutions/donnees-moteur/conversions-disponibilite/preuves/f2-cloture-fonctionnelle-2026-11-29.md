# Bilan de clôture fonctionnelle F2 — conversions et disponibilité (2026-11-29, GO du chef)

**Statut retenu** : **« F2 — périmètre fonctionnel implémenté et validé sur
l'environnement de stabilisation ; points complémentaires et intégration T8 suivis
séparément. »** — F2 n'est **ni globalement intégrée, ni livrée** ; aucun déploiement ni
application sur d'autres espaces n'est réclamé.

**Objet** : consigner la clôture du périmètre fonctionnel de F2 après la campagne finale
T7 (`preuves/t7-campagne-2026-11-29.md`, § 11.28), avec la cohérence des décisions métier
et leur application, les limites assumées et les points fonctionnels encore ouverts —
sans rouvrir les travaux F2 déjà validés.

## 1. Éléments implémentés et validés

### 1.1 Code (arbre C `feature/conversion-engine-tests`, chaîne committée jusqu'à `f9c6a96`)

- **Registre cible des unités** : modèle cible validé, correspondance durable, migration
  M4, bascule stricte de lecture, suppression `unit_aliases`, gardes anti-résurrection ;
  lecture **cible d'abord** (`composeRuntimeLookup`) — les ids techniques `UNT_…` portent
  `ingredient_units.unit_id`, `conversion_reference_unit_id` et les alias D5 ; **aucun
  repli silencieux vers le seed** (`byId(seed)` = `null` pour toute unité couverte) ;
  seed limité au cold start.
- **Moteur de conversion et disponibilité quantitative** : quatre conclusions jamais
  fusionnées (`confirmed` / `estimated` / `indeterminate` / `missing`), couverture exacte
  ou estimée prouvée avant toute contribution impossible (jamais de faux « missing »),
  héritage de l'unité de ligne (`asEquivalence`), modes d'emplacement, sommes séparées ;
  mapping d'affichage et codes de raisons dans l'interface, traduction hors du core.
- **Backoffice des équivalences** : gestion par ingrédient (`ingredient_units`) sur le
  registre cible, libellés via le registre, workflow d'atelier/validation respecté.
- Validation permanente : unitaire **1 380 passés / 7 sautés / 1 échec gelé**
  (`unitAliasesRemoval`, historique distinct), émulateur **54/54**, tsc = **DT-01 seule**
  (1 erreur TS2345 restante), garde d'architecture verte.

### 1.2 Décisions métier — cohérence vérifiée appliquée (contrôles T7, lecture seule sur `demo-chnawa-f2-wave1`)

| Décision validée | Application démontrée |
| --- | --- |
| D1 — 62 références validées | 62/62 (formes d'achat héritées résolues) ; 113 références `UNT_…` (47 GRAM / 3 MILLILITER / 63 comptés-conditionnements) |
| D2/D5 — formes écrites et alias | 113 documents ingrédients (puts entiers validés), alias baguette → unité comptée cible, 55 équivalences FK-résolues (4 exact / 51 estimated) |
| D3 — facteurs cuillères | TABLESPOON = 15, TEASPOON = 5 relus dans le registre ; verdicts farine/pesto estimés via ces facteurs |
| D4 — huile = litre, pas de voie grammes | « grams are not a path » → `indeterminate/conversion-impossible` ; huile vs 0,5 l = `confirmed/exact-sufficient` |
| Pesto — ancrage (option b) | référence `g`, TABLESPOON = 16 g estimated (note conservée) ; verdict « 2 c.à.s vs 100 g » = `estimated/estimated-sufficient` |
| Harissa / menthe suspendues | aucune référence, aucune ligne, aucun contexte moteur (vérifié) |
| Ordre sweep → M4 | verrouillé et vérifié aux campagnes M4 et sweep |
| Données de vague clées par codes fonctionnels | résolus code → `UNT_…` depuis le registre propre à chaque espace (convention des ids par espace) |

### 1.3 Données — vague 1 appliquée sur l'espace de stabilisation

`demo-chnawa-f2-wave1` : état final **354 docs** (différentiel exact 170 = 168 créés +
2 mis à jour, 0 suppression) — 113 ingrédients, 55 équivalences, 2 facteurs de cuillère,
registre 71 unités (35 cibles `UNT_…` + 35 tombstones + `jaune` hérité actif),
4 dimensions, 35 traductions, 72 correspondances. Idempotence vérifiée (re-puts → état
byte-identique), intégrité FK/doublons/fuites-seed/traductions vérifiée, 11/11 verdicts
moteur identiques à `wave1-OK.json`. Sauvegardes B1/B2/B3 sur disque (arbre C,
`.vitest/audit-vague1-2026-11-28/`).

### 1.4 Validation finale T7

Bilan : **5 contrôles conformes sur 7 ; 2 contrôles qualité en échec (Oxlint et
Prettier)** — isolation prouvée (garde de process, 5 espaces byte-stables avant/après,
suites destructives confinées au project ID jetable). Détail complet :
`preuves/t7-campagne-2026-11-29.md`.

## 2. Contrôles qualité non conformes — mention explicite (jamais masqués)

- **T7 : 5/7 conformes** — **Oxlint en échec (DT-02)** et **Prettier en échec (DT-03)**
  sur l'arbre committé ; ces deux dettes **ne remettent pas en cause** les résultats des
  conversions, des données Wave 1 ou de l'isolation, mais elles **ne sont ni résolues ni
  présentées comme résolues**.
- **DT-01** : 1 erreur TypeScript restante (TS2345 `lotF1LegacyFixture.test.ts`) — les
  8 erreurs d'origine restent l'historique documenté.
- **Échec historique `unitAliasesRemoval`** (artefact d'archive absent) : maintenu
  distinct, jamais déclaré résolu.
- **DT-01, DT-02, DT-03 : reportées à une campagne dédiée de résorption de la dette
  technique**, après la finalisation fonctionnelle de F2 (périmètre, validations et
  commits dédiés). Aucune correction engagée à ce stade.

## 3. Vérifications complémentaires encore nécessaires (points ouverts, visibles)

1. **Collisions de catégories sur les arbres réels du chef** — le sweep option A a validé
   la garde m7 sur un jeu représentatif isolé ; cette validation **ne démontre PAS**
   l'absence de collisions dans les arbres historiques réels (copie représentative en
   émulateur ou contrôle en base réelle, sous décision explicite).
2. **Forme d'achat « c.à.s / L »** (Huile d'olive tunisienne) — id `null`, libellé
   verbatim conservé (arbitrage « présence seule ») ; détermination manuelle attendue.
   Aucune référence de conversion ne s'appuie sur cette forme.

## 4. Livraison éventuelle sur d'autres espaces

La vague 1 n'est appliquée que sur l'espace de stabilisation dédié
`demo-chnawa-f2-wave1`. Toute application sur un espace réel (données du chef) ou tout
déploiement est une **livraison** : jamais réclamée, jamais effectuée, soumise à une
décision explicite du chef avec ses propres contrôles (backups, empreintes, différentiel).

## 5. Intégration T8 — sous autorisation distincte

Les branches de travail (C `feature/conversion-engine-tests` @ `f9c6a96`, B
`docs/conversion-ingredient-audit`, D `docs/f2-coherence-audit`) ne sont **pas fusionnées**
dans `develop` ; T8 (réconciliation du correctif de travail, intégration, contrôles)
reste un chantier séparé sous GO explicite. Aucun push, PR, merge, release ni
déploiement n'a été effectué.

## 6. Preuves

- T7 : `preuves/t7-campagne-2026-11-29.md` + artefacts `.vitest/audit-t7-2026-11-29/`
  (arbre C, ignorés par Git).
- Wave 1 : `preuves/wave1-application-2026-11-29.md`, `preuves/wave1-preflight-espace-dedie-2026-11-29.md`,
  backups B1/B2/B3 (arbre C, `.vitest/audit-vague1-2026-11-28/`).
- Arbitrages : `preuves/f2-dossier-arbitrage-final-2026-11-28.md`,
  `preuves/bc-compte-rendu-consolide-2026-11-28.md`, audit consolidé 118 (arbre B).
- M4 et sweep : `preuves/m4-campagne-c2-rapport-2026-11-28.md`,
  `preuves/sweep-categories-optiona-rapport-2026-11-28.md`.
- Dettes : `docs/roadmap.md` (registre Dette technique, DT-01/DT-02/DT-03).
