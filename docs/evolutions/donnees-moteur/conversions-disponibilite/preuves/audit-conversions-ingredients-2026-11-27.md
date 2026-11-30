# Audit consolidé des conversions des ingrédients (2026-11-27)

**Objet** : tableau global des ingrédients et de leurs équivalences, à des fins de
revue et d'arbitrage du chef. **Lecture seule — aucune référence de conversion
appliquée ou persistée.** Périmètre : le catalogue intégré (118 ingrédients,
`initialIngredients`) lu contre le registre strict (seed dérivé des tables du code,
aucun alias persisté). Preuve détaillée ligne par ligne :
`.vitest/audit-conv-2026-11-27/conversions-audit.json` (118 entrées : nom, forme
écrite, id de référence, unité résolue, famille, facteur vers la base, statut).

## 1. Bilan global

| Statut | Ingrédients |
|---|---|
| **Résolus** (id de registre) | **117 / 118** |
| Résolus par forme écrite (jeton du seed) | (inclus) |
| **Non résolus** | **1** — « Huile d'olive tunisienne » : forme écrite historique `c.à.s / L` |

Familles après résolution : **masse 58** (base g), **volume 20** (base ml),
**comptées/commerciales 40** (aucune dimension — pas de conversion standard possible
sans équivalence déclarée).

Formes écrites par unité (extraction) : kg ×36, pièce ×11, c.à.c ×10, 100 g ×8, botte ×6,
c.à.s ×6, 500 g ×5, boîte ×4, pot ×4, bouteille ×3, tranche ×2, rouleau ×2, sachet ×2,
200 g ×2, 250 g ×2, L ×2 + unités uniques (tête, barquette 250 g, paquet (500g), paquet,
paquet (10 pcs), boule, boîte (250 g), boîte (400 ml), brique (20 cl), tablette (100 g),
pincée, 50 g, **c.à.s / L**).

## 2. Conversions standard possibles (niveau de certitude : établi)

- **kg** (36) : ×1000 vers g — facteur standard, sans équivalence à déclarer ;
- **L** (2), **brique (20 cl)** : ×1000 / ×200 vers ml — facteurs standard
  (`brique (20 cl)` : unité du registre avec facteur, résolue) ;
- **100 g / 200 g / 250 g / 500 g / 50 g / barquette (250 g) / tablette (100 g) /
  boîte (400 ml) / paquet (500g)** : unités de masse/volume du registre avec facteur
  exact vers g/ml — conversion standard directe.

## 3. Conversions spécifiques nécessaires (équivalences à déclarer — arbitrage)

Unités **sans facteur établi** (par nature jamais inventé) :
- **Cuillères = unités de VOLUME sans facteur** (classification effective du registre
  cible, vérifiée ligne par ligne dans l'artefact : `c.à.s` ×6 et `c.à.c` ×10 résolues
  vers `c-a-s`/`c-a-c`, famille `volume`, facteur `None`) — une conversion vers ml
  exige soit un **facteur standard déclaré par le chef** (une cuillère vaut-elle 15 ml
  partout ?), soit une **équivalence par ingrédient** (`ingredient_units`) ;
- **unités comptées/commerciales sans dimension** : `pièce` (11), `botte` (6),
  `boîte` (4), `pot` (4), `bouteille` (3), `tranche` (2), `rouleau` (2), `sachet` (2),
  `tête`, `boule`, `paquet`, `paquet (10 pcs)`, `pincée` (1). Chaque équivalence est
  **par ingrédient** (poids d'une pièce, d'une botte…) — à saisir dans
  `ingredient_units` (déjà prévu par le modèle), pas dans le registre.

## 4. Valeurs ambiguës ou impossibles

| Cas | Nature | Proposition | Certitude |
|---|---|---|---|
| **`c.à.s / L`** (huile d'olive) | forme historique jamais une unité (présence seule, arbitrage chef antérieur) | réattribution manuelle par le chef : « L » (prix au litre) ou équivalence par c.à.s via `ingredient_units` | à arbitrer |
| cuillères (volume sans facteur) | volume sans facteur établi (jamais inventé) | facteur standard OU équivalences par ingrédient — arbitrage du chef | à arbitrer |
| formes composées (`paquet (10 pcs)`, `boule`, `tête`…) | unités comptées de vente | équivalence par ingrédient ou conservation « sans conversion » | établi (modèle) |

## 5. Traitement proposé (après votre revue, rien d'automatique)

1. **kg / L / formes de masse-volume à facteur** : application directe du registre
   (aucune équivalence à déclarer) — certitude haute ;
2. **unités comptées** : tableau des équivalences à compléter par le chef
   (`ingredient_units`, `ingredientUnitId` déterministe) — seulement pour les
   ingrédients où une équivalence a du sens ;
3. **`c.à.s / L`** : arbitrage manuel unique.

Rien n'est appliqué ni persisté à ce stade : ce tableau est soumis à votre revue.
