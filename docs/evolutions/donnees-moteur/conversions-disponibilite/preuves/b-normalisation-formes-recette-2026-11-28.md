# Proposition de normalisation des 11 formes d'unités de recette non résolues (chantier F2-B, 28/11/2026)

**Objet** : réponse au GO du chef 28/11 — proposition de normalisation des 11 formes non
résolues du scan (`b-tableau-consolide-final-2026-11-28.md`, constat § 1), distinguant
l'**unité quantitative**, les **descripteurs de préparation ou de partie de l'aliment**, les
formes nécessitant **réellement une nouvelle unité**, et les formes qui doivent **rester non
convertibles**. **Proposition seule : aucune donnée métier modifiée, aucune référence créée ;
la normalisation textuelle n'autorise jamais une conversion quantitative nouvelle.**

## 1. Règle de cadrage (verrouillée)

Normaliser une forme de recette = la faire correspondre à une **unité déjà existante du
registre**. Cela ne crée **aucun droit de conversion** : la convertibilité d'une ligne reste
déterminée uniquement par (a) le facteur établi de l'unité du registre, (b) une équivalence par
ingrédient déclarée (arbitrage du chef), ou (c) l'absence de conversion (état légitime). Un
descripteur déplacé n'est **jamais** traduit en quantité.

## 2. Classification proposée des 11 formes

### Classe N1 — unité quantitative + descripteur de préparation/état à détacher (6 formes)

L'unité existe au registre **avec facteur établi** ; seule la suffixe textuelle bloque la
résolution. Normalisation proposée : unité du registre + descripteur détaché (jamais converti).

| Forme brute | Ingrédient | Unité cible (facteur) | Descripteur à détacher |
|---|---|---|---|
| « g (blanc ou cuisse) » | Poulet | `g` (1000 → kg) | partie de l'aliment (blanc ou cuisse) |
| « g (trempés) » | Pois chiches | `g` | état de préparation (trempés) |
| « L (friture) » | Huile d'olive | `L` (→ ml) | usage (friture). **Note** : la référence de l'ingrédient reste « c.à.s / L » **non résolu** jusqu'à l'arbitrage du chef — la normalisation de la ligne de recette ne préjuge pas de cet arbitrage |
| « pièces (durs) » | Œuf | `pièce` (comptée) | état de cuisson (durs) |
| « pièce (dur) » | Œuf | `pièce` (comptée) | état de cuisson (dur) |
| « pièce (frite en petits dés) » | Pomme de terre | `pièce` (comptée) | préparation (frite en petits dés) |

### Classe N2 — unité quantitative + descripteur de préparation à détacher, variante de pluriel (1 forme)

| Forme brute | Ingrédient | Unité cible (facteur) | Descripteur à détacher |
|---|---|---|---|
| « pièce (frites) » | Pomme de terre | `pièce` (comptée) | préparation (frites) |

### Classe N3 — alias manquant, unité comptée existante (2 formes)

L'unité **existe au registre** mais la forme de recette ne s'y raccorde pas :

| Forme brute | Ingrédient | Constat | Normalisation proposée |
|---|---|---|---|
| « gousse » | Ail (×8 lignes, 8 recettes) | le registre porte l'id **`gousses`** (pluriel) ; le singulier n'a pas d'alias | alias « gousse » → `gousses` (registre), ou normalisation d'écriture du seed ; reste **comptée sans facteur** — aucune conversion quantitative nouvelle |
| « baguette » / « baguettes rassis » | Pain / Baguette (×2 lignes) | l'unité de référence de l'ingrédient est `pièce` ; « baguette » est le nom commercial de la pièce | rattacher à `pièce` (unité de l'ingrédient), descripteur « rassis » détaché ; **pas d'alias global** « baguette » → pièce (il ne vaudrait que pour cet ingrédient — voie par ingrédient si un jour quantitatif) |

### Classe N4 — nécessite réellement une nouvelle unité (1 forme)

| Forme brute | Ingrédient | Constat | Options (arbitrage du chef) |
|---|---|---|---|
| « jaunes » | Œuf (×1) | sous-partie de l'aliment (jaune d'œuf) — **pas** un œuf entier ; rattacher à `pièce` serait faux sémantiquement | (a) nouvelle unité comptée `jaune` au registre (sans facteur — non convertible en l'état, équivalence par ingrédient possible plus tard) ; (b) traiter le jaune comme sous-ingrédient séparé (changement de modèle, plus lourd) ; (c) laisser en parking. **Aucune option n'est appliquée sans GO** |

### Classe N5 — restent non convertibles (toutes les comptées)

Après normalisation, les lignes rattachées à `pièce`, `gousses`, `jaune` éventuel restent
**sans conversion quantitative** (unités comptées sans dimension) : la normalisation change
la **résolution** (la ligne devient lisible du moteur comme unité de registre), jamais la
**convertibilité**. Les statuts de disponibilité correspondants restent honnêtes :
`quantitative-not-allowed` sans référence, ou comparaison en comptées homogènes.

## 3. Bilan

| Classe | Formes | Nature | Conversion quantitative après normalisation |
|---|---|---|---|
| N1 | 6 | unité + descripteur détachable | celle de l'unité du registre (g, L : établie ; pièce : comptée, aucune) |
| N2 | 1 | idem, pluriel | idem |
| N3 | 3 lignes (2 formes) | alias manquant vers unité existante | aucune (comptées) |
| N4 | 1 | **nouvelle unité nécessaire** | aucune (à déclarer par équivalence si le chef la veut un jour) |
| **Total** | **11** | | **aucune conversion nouvelle** — seule la lisibilité du moteur progresse |

## 4. Voies d'application possibles (pour arbitrage — rien d'appliqué)

- **Voie A — règle de lecture** (code) : le résolveur de recette ignore les qualificateurs
  entre parenthèses/suffixes connus et lit l'unité sous-jacente (les descripteurs restent
  affichés tels quels) — avantage : vaut pour les recettes réelles en base sans réécriture ;
  inconvénient : logique de parsing à spécifier précisément (liste des descripteurs ?).
- **Voie B — normalisation d'écriture** (données) : réécrire les unités des lignes de recette
  (seed intégré maintenant ; recettes réelles en base sous autorisation distincte) — avantage :
  zéro logique de parsing ; inconvénient : les descripteurs n'ont pas de champ dédié (perdre
  « durs »/« frites » de l'affichage, ou les déplacer vers un champ de note).
- **Voie C — mixte** : alias pour N3 (gousse), règle de lecture pour N1/N2, arbitrage N4.

Les trois voies restent **sans effet quantitatif** (règle § 1). La voie applicative est une
décision du chef ; elle est distincte de l'arbitrage des équivalences spécifiques (39 cas) et
des cuillères (16 cas), qui restent suspendus.

## 5. Statuts

Décision demandée : GO de voie (A/B/C) et arbitrage N4 — avant tout code ou donnée.
Proposition lecture seule : aucun fichier de code ni de données modifié par ce document.
