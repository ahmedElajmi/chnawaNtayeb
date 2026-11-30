# Dossier d'arbitrage final F2 — les 7 décisions restantes (28/11/2026)

**Objet** : dossier unique pour arbitrer les points métier **sans relire les rapports
techniques**. Chaque décision porte : recommandation argumentée, preuves (référencées),
conséquences, risques, et **ce qui exige réellement votre choix**. Aucune donnée métier
modifiée, aucune référence ou équivalence appliquée à ce stade ; aucun facteur inventé ;
aucune estimation transformée en exact ; le moteur reste autonome et déterministe.

**Mécanique d'application (rappel, déjà validée en code)** : une référence d'ingrédient =
`conversion_reference_unit_id` (id `UNT_…` du registre) ; une équivalence par ingrédient =
une ligne `ingredient_units` (`iu_<ingrédient>_<unité>`) portant
`{reference_units_per_unit, accuracy: exact | estimated, note?}`. Une unité **autorisée sans
équivalence = présence seule**, jamais une quantité. L'écriture en base reste une **opération
distincte sous GO** (répétition émulateur puis application, autorisations séparées).

---

## Décision 1 — Les 62 références candidates (certaines)

| | |
|---|---|
| **Recommandation** | **GO unique de validation** de la liste telle que documentée (tableau B, classe « certain »). Un seul arbitrage pour les 62 : la liste est homogène (facteurs exacts du code, aucune ambiguïté). |
| **Preuves** | tableau B @ `7d47006` (62 lignes, facteur + origine : registre du code) ; audit consolidé du 27/11 (nombres identiques) ; campagne M4 PASSED (registre cible vérifié sur les deux espaces). |
| **Conséquences** | active le quantitatif sur ces 62 ingrédients : conversions exactes, couverture `confirmed`, agrégations intra-famille, coût au prix marché. |
| **Risques** | faible : facteurs déjà en code et testés ; l'écriture en base est réversible (backup + restauration testée, discipline M4). |
| **Votre choix réel** | valider la liste en bloc, **ou** retirer des ingrédients de la validation (à nommer). GO d'application en base = autorisation distincte ultérieure. |

## Décision 2 — Les 39 équivalences spécifiques (comptées : pièce, botte, pot…)

| | |
|---|---|
| **Recommandation** | **GO du principe + remplissage par lots**. Il n'existe **aucune valeur inventable** : chaque équivalence (poids d'une pièce, d'une botte…) est un fait que **vous seul** pouvez déclarer. Proposez pour chaque ingrédient soit une valeur, soit « sans conversion » (état légitime du modèle). Ordre de priorité proposé (usage quantitatif élevé) : **lot 1** œuf, citron, thon en boîte, tomate concentrée, yaourt, miel ; **lot 2** légumes/fruits à la pièce (carotte, oignon, pomme…) ; **lot 3** le reste (pâtes à tarte, sachets, bouteilles…). |
| **Preuves** | tableau B classe « spécifique » (39 lignes, unité + recettes où elle est utilisée) ; modèle `ingredient_units` validé en code (CT-A1, exact/estimated séparés). |
| **Conséquences** | sans déclaration : ces ingrédients restent en présence seule (comparaison en pièces homogènes seulement). Avec déclaration `estimated` : couverture `estimated` (jamais `confirmed`) — la distinction des quatre statuts est préservée. |
| **Risques** | valeur mal choisie = couverture approchée trompeuse → atténué par `accuracy: estimated` + note portée comme donnée ; ne jamais déclarer `exact` sans mesure fiable. |
| **Votre choix réel** | (a) remplir les valeurs lot par lot (tableaux ci-dessous, schéma validé du 28/11), (b) marquer explicitement « sans conversion » pour ceux que vous ne voulez pas quantifier. |

**Schéma validé (répétition T1/T2 du 28/11, § 11.23)** — une ligne remplit exactement :

1. **Référence de masse `g`** pour les ingrédients achetés à l'unité comptée, **lorsque cette référence est pertinente** ; pour les liquides et pâtes conditionnés (bouteilles, pots de sauce), la référence **`ml`** est proposée quand elle est plus pertinente. Une référence comptée elle-même (pièce) rendrait la comparaison identique exacte et annulerait l'équivalence — c'est le constat n° 1 de la répétition.
2. **Équivalence déclarée par ingrédient** : « 1 unité comptée = ? g (ou ml) » — la valeur est écrite dans l'unité de référence choisie.
3. **`exact` ou `estimated` selon la fiabilité réelle** : `exact` uniquement pour un poids d'emballage fiable et stable (étiquette précise, même conditionnement systématique) ; `estimated` pour toute moyenne d'usage — une couverture `estimated` n'est **jamais** remontée en `confirmed`.
4. **« Sans conversion » explicite** : la ligne reste en présence seule (comparaison en unités homogènes uniquement) — état légitime du modèle, jamais un échec.

Aucune valeur n'est préremplie : chaque nombre est un fait que vous seul déclarez.

**Tableaux à remplir (39 ingrédients, classe « spécifiques » du tableau B @ `7d47006`)** :

*Lot 1 — usage quantitatif élevé (6)*

| Ingrédient | id | Unité comptée | Référence proposée | 1 unité = ? (valeur, dans la référence) | exact / estimated | ou « sans conversion » |
|---|---|---|---|---|---|---|
| Œuf | ing_oeuf | pièce | g | **50 g** (chef, 28/11 soir) | **estimated** | — |
| Citron | ing_citron | pièce | g | **58 g** (chair comestible — chef) | **estimated** | — |
| Thon en boîte | ing_thon_boite | boîte | g | **165 g** (égouttée, au naturel — chef) | **estimated** | — |
| Tomate concentrée | ing_tomate_concentree | c.à.s | g | **17 g** (chef — l'arbitrage retient la CUILLÈRE, pas la boîte) | **estimated** | — |
| Yaourt nature | ing_yaourt | pot | g | **110 g** (chef) | **estimated** | — |
| Miel | ing_miel | c.à.s | g | **21 g** (chef — l'arbitrage retient la CUILLÈRE ; le pot reste sans équivalence) | **estimated** | — |

*Lot 2 — légumes, fruits, herbes et pain à l'unité ou à la botte (16)*

| Ingrédient | id | Unité comptée | Référence proposée | 1 unité = ? (valeur, dans la référence) | exact / estimated | ou « sans conversion » |
|---|---|---|---|---|---|---|
| Ail | ing_ail | tête | g | … | … | ☐ |
| Artichaut | ing_artichaut | pièce | g | … | … | ☐ |
| Avocat | ing_avocat | pièce | g | … | … | ☐ |
| Basilic | ing_basilic | botte | g | … | … | ☐ |
| Betterave | ing_betterave | pièce | g | … | … | ☐ |
| Blettes / Épinards | ing_blette | botte | g | … | … | ☐ |
| Céleri | ing_celeri | botte | g | … | … | ☐ |
| Chou | ing_chou | pièce | g | … | … | ☐ |
| Citron vert | ing_citron_vert | pièce | g | … | … | ☐ |
| Coriandre fraîche | ing_coriandre | botte | g | … | … | ☐ |
| Épinards | ing_epinards | botte | g | … | … | ☐ |
| Laitue | ing_laitue | pièce | g | … | … | ☐ |
| Pak choï | ing_pak_choi | pièce | g | … | … | ☐ |
| Pain / Baguette | ing_pain_baguette | pièce | g | … | … | ☐ |
| Persil | ing_persil | botte | g | … | … | ☐ |
| Tortillas de blé | ing_tortilla | pièce | g | … | … | ☐ |

*Lot 3 — conditionnés (boîtes, pots, bouteilles, sachets, pâtes, tranches) et cas limites (17)*

| Ingrédient | id | Unité comptée | Référence proposée | 1 unité = ? (valeur, dans la référence) | exact / estimated | ou « sans conversion » |
|---|---|---|---|---|---|---|
| Eau de fleur d'oranger | ing_fleur_oranger | bouteille | ml | … | … | ☐ |
| Feuilles de Brick / Malsouka | ing_malsouka | paquet (10 pcs) | g (ou pièce après arbitrage D5) | … | … | ☐ |
| Jambon de dinde | ing_jambon | tranche | g | … | … | ☐ |
| Levure boulangère | ing_levure | sachet | g | … | … | ☐ |
| Maïs doux | ing_mais | boîte | g | … | … | ☐ |
| Maïzena / Fécule | ing_maizena | boîte | g | … | … | ☐ |
| Nwasser (Carrés de pâte) | ing_nwasser | paquet | g | … | … | ☐ |
| Pain de mie | ing_toast | tranche | g | … | … | ☐ |
| Pâte à pizza | ing_pate_pizza | boule | g | … | … | ☐ |
| Pâte brisée | ing_pate_brisee | rouleau | g | … | … | ☐ |
| Pâte feuilletée | ing_pate_feuilletee | rouleau | g | … | … | ☐ |
| Poudre de Mloukhiya | ing_mloukhiya_poudre | sachet | g | … | … | ☐ |
| Ricotta / Sicilien | ing_ricotta | pot | g | … | … | ☐ |
| Sauce soja | ing_sauce_soja | bouteille | ml | … | … | ☐ |
| Sel & Poivre | ing_sel_poivre | pincée | g (pertinence douteuse) | … | … | ☐ |
| Tahina (crème de sésame) | ing_tahina | pot | g | … | … | ☐ |
| Vinaigre | ing_vinaigre | bouteille | ml | … | … | ☐ |

Notes de lecture : `ing_sel_poivre` (pincée) — une équivalence pincée→g est probablement sans objet, « sans conversion » est un choix attendu ; `ing_malsouka` — si l'arbitrage D5 retient l'alias `pièce` par ingrédient, l'équivalence pourra viser la pièce plutôt que le paquet ; les références proposées (`g`, `ml`) restent modifiables — seule compte la cohérence entre la référence choisie et l'unité dans laquelle la valeur est exprimée. Les 16 « ambigus » (cuillères, décision 3) rejoignent ce même tableau si la voie B est retenue, avec `c-a-s`/`c-a-c` comme unités autorisées.

## Décision 3 — Stratégie de conversion des cuillères (16 ingrédients : c.à.s ×6, c.à.c ×10)

| | |
|---|---|
| **Recommandation** | **Voie B (équivalences par ingrédient)**. Une cuillère est un volume réel, mais sa valeur standard n'est **jamais déclarée par vous** à ce jour ; l'appliquer universellement (voie A) attribuerait le même facteur à 1 c.à.s de cacao et 1 c.à.s de harissa — conversions exactes partout, risque de fausse précision sur des épices dosées à la cuillère. La voie B : mêmes unités, conversion seulement là où vous déclarez une valeur (`estimated`), le reste reste en présence seule. |
| **Preuves** | audit du 27/11 + tableau B (16 lignes « ambigu », facteur jamais établi) ; règle verrouillée « aucun facteur inventé » (vos GO répétés) ; le registre porte déjà `c-a-s`/`c-a-c` en **volume sans facteur** (campagne M4). |
| **Conséquences** | voie A : 16 ingrédients quantitatifs d'un coup, dès que vous déclarez la valeur standard (à écrire dans le registre, décision explicite) ; voie B : conversion progressive, ingrédient par ingrédient, dans le même tableau que la décision 2. |
| **Risques** | voie A : faux sentiment d'exactitude ; mélange d'épices agrégées en ml avec des liquides. Voie B : couverture quantitative plus lente à obtainir. |
| **Votre choix réel** | A (facteur standard unique déclaré par vous : valeur + validation) **ou** B (par ingrédient). Si B : les 16 ingrédients rejoignent la procédure de la décision 2 (avec c.à.s/c.à.c comme unités autorisées). |

## Décision 4 — `c.à.s / L` (huile d'olive tunisienne)

| | |
|---|---|
| **Recommandation** | **Attribuer la référence à `L`** (facteur établi 1000 ml ; l'huile se vend et se stocke au litre ; la seule ligne de recette du corpus utilise « L (friture) »). La forme « c.à.s / L » reste historiquement préservée (`default_purchase_unit_legacy_label`), jamais réécrite. |
| **Preuves** | tableau B ligne « non résolu » ; scan des recettes (1 ligne « L (friture) », aucune ligne c.à.s pour l'huile d'olive) ; forme historique jamais une unité (arbitrage antérieur M2 v2). |
| **Conséquences** | l'huile devient quantitative en L (exact) ; si vous voulez aussi la c.à.s sur cet ingrédient, une équivalence par ingrédient (décision 2/3-B) peut l'ajouter plus tard. |
| **Risques** | quasi nuls ; réversible. |
| **Votre choix réel** | valider `L` comme référence (ou demander `c.à.s` + équivalence à déclarer). |

## Décision 5 — Les 11 formes d'unités de recette non reconnues

Recommandations **par classe** (significations métier différentes — jamais fusionnées) :

| Classe | Formes | Recommandation | Votre choix réel |
|---|---|---|---|
| N1/N2 (7) — unité du registre + descripteur de préparation/état | « g (blanc ou cuisse) », « g (trempés) », « L (friture) », « pièces (durs) », « pièce (dur) », « pièce (frites) », « pièce (frite en petits dés) » | **Règle de lecture (voie A)** : le résolveur ignore les qualificateurs entre parenthèses et lit l'unité sous-jacente ; le descripteur reste affiché tel quel. **Aucun effet quantitatif** au-delà du facteur déjà établi de l'unité. | valider la règle de lecture (code) — ou la voie B (réécriture des textes des recettes, réelles comprises, sous GO distinct) |
| N3 (2 formes) — alias manquant vers une unité existante | « gousse » (ail), « baguette(s rassis) » (pain) | « gousse » → alias vers l'unité `gousses` du registre (rattachement global sûr) ; « baguette » → **rattachement par ingrédient** vers `pièce` (jamais d'alias global « baguette ») | valider les deux rattachements |
| N4 (1 forme) — nécessite réellement une décision | « jaunes » (jaune d'œuf) | **Nouvelle unité comptée `jaune` sans facteur** au registre (sémantique préservée, conversion possible plus tard par équivalence) — alternatives : sous-ingrédient séparé (plus lourd) ou parking (statu quo) | choisir l'option |
| N5 — rappel | toutes les comptées ci-dessus | après normalisation, elles restent **sans conversion quantitative** (unités comptées sans dimension) — la normalisation change la lisibilité, jamais la convertibilité | — |

**Verrou rappelé** : la normalisation textuelle **n'autorise jamais** une conversion
quantitative nouvelle ; les descripteurs ne deviennent jamais des quantités.

## Décision 6 — Sort des 2 fichiers C supersédés (worktree D)

| | |
|---|---|
| **Recommandation** | **Abandonner** : restaurer `src/core/kitchen/availability.ts` et `availability.test.ts` du worktree D à l'état commité (`git checkout`), le portage local préalable étant **supersédé** par la version validée et commitée de C (`5176021` + `f0fdae8`, mêmes règles métier sur la structure refactorée). Le worktree D redevient propre ; la branche D reste purement documentaire. |
| **Preuves** | § 11.21 de `evolution.md` ; les deux commits C validés (tests 1 370 verts, matrice complète). |
| **Conséquences** | aucune perte : le comportement corrigé vit dans la branche C ; le delta D restant n'apporte rien de plus. |
| **Risques** | aucun (l'état local est reproductible depuis l'historique Git et `.vitest/fix-preserved/`). |
| **Votre choix réel** | GO d'abandon (ou conserver en l'état jusqu'à l'intégration des branches). |

## Décision 7 — Unicité des catégories sur les données historiques réelles — **ARBITRÉE (chef, 28/11)**

| | |
|---|---|
| **Décision du chef** | L'application est actuellement **presque vide** : aucun export représentatif n'existe et aucun export artificiel ne sera créé. Stratégie retenue : **(1)** le sweep option A valide le mécanisme m7 (garde, détection, restauration) ; **(2)** l'absence de collisions dans les données historiques réelles **n'est pas déclarée démontrée** ; **(3)** l'audit global des données réelles est **reporté à leur enrichissement progressif** ; **(4)** les contrôles d'unicité restent **actifs à chaque création et modification** de catégorie ; **(5)** des contrôles d'intégrité **périodiques** accompagneront l'ajout de données ; **(6)** aucun export artificiel ni accès à une base de production ne sera demandé. |
| **Traçage retenu** | « Mécanisme validé, audit global des données reporté faute de volume de données représentatif ». |
| **Preuves** | rapport option A (`4df2ac4`) : 5a/5b/5c (garde, détection, restauration) ; limite de portée consignée dans la traçabilité (@ `05c2f03`) ; garde m7 permanente à l'écriture. |
| **Conséquences** | D7 est **clôturée** ; l'audit global devient une ligne du plan d'enrichissement progressif (contrôle d'intégrité+unicité à chaque lot de données, preuve à chaque enrichissement). |
| **Risques** | maîtrisés : la garde protège l'avenir ; les contrôles périodiques rattrapent l'existant à chaque lot. |

---

## Récapitulatif — ce que je fais dès votre GO (sans autre échange)

| GO | Ce qui est déclenché |
|---|---|
| D1 (bloc) | procédure d'écriture des 62 références préparée (répétition émulateur, puis application réelle sous autorisation distincte) |
| D2 + D3-B + D4 | procédure d'écriture des équivalences déclarées (vous remplissez les tableaux) |
| D3-A | valeur standard de cuillère à déclarer par vous, puis écriture registre (distincte) |
| D5 | implémentation de la règle de lecture (N1/N2), alias `gousse`, rattachement `baguette` par ingrédient, nouvelle unité `jaune` si choisie — code testé, commit sous périmètre présenté |
| D6 | nettoyage immédiat du worktree D (checkout des 2 fichiers) |
| **D7 — ARBITRÉE** | clôturée ; le contrôle d'unicité/intégrité des catégories devient une **étape permanente du plan d'enrichissement progressif** (à chaque lot de données : sweep lecture seule + preuve) |

## Finalisation technique — état et chemin de clôture

**Terminé et acquis** (aucune reprise) : registre cible + M4 + bascule stricte (chantiers A/F2) ;
corrections D + campagne M4 PASSED ; correction matrice C commitée (`5176021`, `f0fdae8`) ;
audits B et D commités ; sweep option A + garde m7 validés ; traçabilité à jour (`05c2f03`).

**Tâches restantes** (dépendances → parallélisables) :

| # | Tâche | Dépendance | En parallèle ? |
|---|---|---|---|
| T1 | Écriture des 62 références (répétition émulateur puis base réelle) | GO D1 + autorisation d'écriture distincte | oui (procédure préparable) |
| T2 | Écriture des équivalences déclarées (`ingredient_units`) | vos valeurs (D2/D3-B/D4) | oui (procédure préparable) |
| T3 | Code de normalisation des formes (D5) — règle de lecture + alias + `jaune` | GO D5 | oui |
| T4 | ~~Sweep catégories sur données réelles~~ → **reporté au plan d'enrichissement progressif** (D7 arbitrée) : contrôle unicité+intégrité à CHAQUE lot de données ajouté, preuve à chaque enrichissement — aucun export artificiel, aucun accès production | D7 arbitrée | — |
| T5 | Nettoyage worktree D (D6) | GO D6 | immédiat |
| T6 | `npm run check` complet sur les branches C et D (DT-01 et `unitAliasesRemoval` gelés, documentés) | rien | oui |
| T7 | Campagne F2 finale (voie unitaire + voie émulateur, rapports datés) | T1–T4 appliqués ou explicitement reportés | après |
| T8 | Intégration des branches (PR vers `develop` selon la convention Git — merge commits, commits préservés) | T7 vert + votre GO (autorisation distincte) | après |

**Critères objectifs de clôture F2 — adaptés à l'état actuel de l'application (presque vide,
enrichissement progressif)** : (1) les 7 décisions arbituées et tracées — D7 l'est désormais
(« mécanisme validé, audit global reporté faute de volume représentatif ») ; (2) les
applications en base exécutées sous GO **ou** explicitement reportées avec décision ; (3)
`npm run check` vert sur les branches (échecs gelés documentés uniquement) ; (4) campagne F2
finale PASSED (unitaire + émulateur) sur le code livré — **la pauvreté des données ne bloque
pas la clôture du code** (le moteur et ses validations sont testés sur jeux de test dédiés,
comme l'option A l'a démontré) ; (5) aucune divergence ouverte ; (6) documentation alignée
(`evolution.md`, `roadmap.md`, `solution/`) ; (7) branches intégrées selon la convention Git,
sous autorisation distincte ; (8) **plan d'enrichissement progressif consigné** : chaque lot
(référentiels et traductions, ingrédients et unités, équivalences réellement validées,
catégories, recettes et leurs unités) est accompagné de validations automatiques et de preuves,
avec contrôle d'unicité et d'intégrité des catégories à chaque lot — aucune donnée fictive
créée pour simuler un catalogue réel.

**Plan d'enrichissement progressif (trame, à affiner lot par lot avec le chef)** — chaque lot :
[1] données préparées et validées (sources déclarées par le chef, aucune invention) ;
[2] validations automatiques (validateIngredient / validateRecipe / validateCategory /
registre des unités / traductions `TRA_` complètes) ; [3] contrôles d'unicité et d'intégrité
(sweep lecture seule categories quand des catégories sont ajoutées) ; [4] répétition sur
émulateur + backup avant application ; [5] application en base sous GO distinct ; [6] preuve
datée (rapport + artefacts). L'audit global des catégories s'exécutera naturellement au fil
des lots (point 5b du plan option A sur les données réelles ajoutées).

**Support visuel** : `preuves/b-tableau-consolide-final-2026-11-28.html` (filtres par classe,
une ligne = une décision) reste le support d'arbitrage ligne à ligne.
