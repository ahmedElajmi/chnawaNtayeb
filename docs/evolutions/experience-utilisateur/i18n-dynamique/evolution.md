# Internationalisation dynamique (registre des langues en base)

> Ids : orientation validée (id de lot **à arbitrer** — point ouvert A.3) · Famille : experience-utilisateur ·
> Statut : orientation **validée** ; **rien d'implémenté** ; convention actuelle = transitoire ·
> Mise à jour : Étape C (21/11/2026)

## 1. Objectifs et périmètre

À terme : **registre centralisé des langues en base** (ajout/activation/désactivation depuis le
backoffice, sans modifier le schéma SQL, les composants ni les formulaires) et **tables de
traduction relationnelles par entité réellement localisable**. **Jamais** de JSON de persistance,
d'EAV ni de table universelle de traductions.

## 2. Contexte et état initial

Convention **en vigueur** (transitoire) : une seule liste `LANGUAGES` (`@/core/shared`) — français
(référence), arabe littéraire, derja latine (3, 7, 9), derja arabe (`derja_ar`) — et contenu
multilingue en champs `<champ>_<langue>` lus via `pickLocalized`/`localizedField` ; le backoffice
suit la langue courante ; **aucun texte affiché en dur** (renvoi `docs/solution/interface.md`,
`docs/solution/comptes.md`).

## 3. Fonctionnalités et règles métier

- Registre des langues **en base** : ajout/activation/désactivation depuis le backoffice —
  l'adaptateur SQL de préparation en colonne `data` JSON est **un écart architectural enregistré**
  (voir point 9 du § Compatibilité permanente) ; l'écart est explicité, jamais normalisé.
- Tables de traduction relationnelles par entité réellement localisable (cible).
- Aucun texte affiché en dur : une erreur d'infrastructure est un **code** que l'interface traduit.

## 4. Décisions et arbitrages

| Id | Décision | Statut |
|----|----------|--------|
| Orientation multilingue validée | registre en base + tables relationnelles = cible ; champs `<champ>_<langue>` + `LANGUAGES` = convention en vigueur en attendant | VALIDÉE (orientation) — rien d'implémenté |
| D-15 | Relecture native des traductions (`assets/cn/i18n.js` des maquettes, 4 langues) avant implémentation | OUVERTE 🚩 |
| A.3 (ouvert) | id de lot de cette évolution | **à arbitrer** (ou statut sans id assumé) |

## 5. Architecture, contrats, modèles

Registre = collection/table de langues (identifiants stables, activation) ; tables de traduction
par entité localisable (clés primaires/étrangères, unicité par langue) — compatible Firestore et
SQL (sémantique identique, révisions et suppressions logiques conservées) ; le JSON reste réservé
aux échanges API et sauvegardes.

## 6. Dépendances

- **Prérequis** : décision de lot (A.3) ; D-15 (relecture native) avant implémentation.
- **Contrats partagés** : `LANGUAGES`/`pickLocalized` (en vigueur), backoffice (édition multilingue),
  CMS (textes, lot contenu-editorial).
- **Débloque** : ajout de langues sans déploiement de code.

## 7. Contraintes sécurité/performance

Aucune référence de langue non enregistrée (relecture du core) ; volumes maîtrisés (index par
langue) ; compatible avec les deux fournisseurs.

## 8. Étapes de réalisation et critères d'acceptation

1. Arbitrage du lot (A.3) + D-15.
2. Registre en base + backoffice de gestion.
3. Migration des champs `<champ>_<langue>` vers les tables (additive, réversible, sans perte).
Critères : aucune régression d'affichage (4 langues + RTL), backoffice suit la langue courante.

## 9. Stratégie de tests

Tests d'aller-retour de migration des textes, tests du registre (activation/désactivation),
i18n 4 langues.

## 10. Preuves disponibles

Convention en vigueur (code commité, tests). Conception : intégralité de l'orientation validée
**transférée ici** (§ 3–8 ci-dessus) — fichier source
`orientation-multilingue-validee.md` — absorbée intégralement ici, puis source supprimée au nettoyage autorisé (couverture contrôlée dans le bilan C5).

## 11. État réel d'avancement, points ouverts, prochaines étapes

Orientation validée, rien d'implémenté. Ouverts : id de lot (A.3), D-15.

## 12. Provenance

Orientation-multilingue validée (absorbée ici — source supprimée au nettoyage autorisé) · registre dissous dans
`docs/roadmap.md` (D-15) · renvois depuis `cms-staged-online/evolution.md` (§ cohérence
multilingue) et `docs/solution/comptes.md`.

## 13. Activation du lot (26/11/2026) — décision structurante du chef : cible directement globale

**Décision validée** : la solution globale de persistance des traductions en base est mise
en place **directement** — la Phase 1 (champs embarqués) proposée pour les unités est
remplacée ; les champs embarqués (`name_fr`, `description_fr`, `instruction_fr`…) seront
**supprimés** après la migration et la vérification exhaustive de leurs usages ; aucun
double système, aucun fallback silencieux. Les décisions, le modèle, la migration et les
impacts sont consignés ici et dans le dossier F2 (§ 11.16) au fil des travaux.

### 13.1 Inventaire factuel des propriétés localisées (26/11/2026, arbre réel)

| Entité | Propriétés localisées | Langues |
|---|---|---|
| `Recipe` | `name`, `description`, `chef_tip` | fr, derja, ar + variante derja_ar (facultative) |
| `RecipeStep` (imbriqué) | `instruction` | 4 |
| `Ingredient` | `name` | 4 |
| `ContentCategory` (les deux arbres) | `name` | 4 |
| `UnitInfo` (units) | `description` (+ nom à venir : registre des unités F2) | 4 |
| Région (comptes) | `name` | fr, ar (2 seulement) |
| Hors périmètre | noms/notes des listes de courses (texte libre utilisateur), textes d'interface (catalogues du code) | — |

**Constat structurant** : les `RecipeStep` n'ont **pas d'identifiant stable** (numéro
renuméroté à l'enregistrement) — la localisation relationnelle des étapes exige un **id
stable par étape** (évolution du modèle `RecipeStep`, migration additive). Les régions
n'ont que 2 langues (fr, ar) — le modèle par ligne (entité, langue) absorbe la différence
naturellement.

### 13.3 Générateur d'identifiants techniques centralisé (26/11/2026)

**Implémentation** (code présent, tests exécutés) : `src/core/shared/entityId.ts` — Nano ID
(alphabet numérique `0123456789`, suffixe **20 chiffres** ≈ 66,4 bits), préfixes par entité
(`UNT_`, `DIM_`, `IUN_`, `TRA_` traductions, `LNG_` langues), format vérifié
(`ENTITY_ID_PATTERN`), validation stricte par préfixe, **aléatoire injectable** (domaine
pur — la valeur Nano ID est produite hors du cœur via le suffixe exporté),
**régénération bornée en cas de collision au stockage** (`generateUniqueEntityId`).
`nanoid@^3.3.20` déclaré en **dépendance directe** (package.json + lockfile ; v3 = CJS,
compatible Node serveur, bundle Vite navigateur et Vitest — environnements réels du
projet). Le mécanisme artisanal `createId` reste utilisé par ses consommateurs actuels
hors registre (courses, planning, `custom_ing_…`) — leur migration vers le nouveau format
est une décision distincte (comme `ING_`/`REC_`, hors périmètre F2) ; les entités du
registre (unités, dimensions, configurations, traductions, langues) utilisent le nouveau
générateur dès leur création.

**Préfixes `TRA_`/`LNG_` non validés** : ils anticipent l'architecture i18n globale
(§ 13.2) qui n'est **pas encore implémentée ni validée** (clé de traduction, identité de
langue : décisions ouvertes). Si le modèle retenu diffère, le générateur sera **ajusté au
modèle validé**, jamais l'inverse — le générateur n'impose rien.

### 13.2 Fondation du cœur i18n global — premier incrément (26/11/2026)

**Implémentation** (code présent, tests exécutés, commit `9600c71`) :

- **Module** `src/core/i18n/model.ts` (TypeScript pur) :
  - **Registre des langues** : `LanguageDoc` (code unique stable, direction rtl/ltr,
    is_active, order) + `parseStoredLanguage` (relecture stricte, jamais réparée) +
    `activeLanguages` (langues actives dans l'ordre du registre, langues du contenu
    seulement) — le registre des langues en base de l'orientation validée.
  - **Tables de traduction par entité** (`TRANSLATION_FIELDS`) : `recipe` (name,
    description, tip), `recipeStep` (instruction), `ingredient` (name), `category`
    (name), `unit` (name, description), `region` (name) — **une ligne par (entité,
    langue), colonnes typées, jamais de table universelle, jamais de colonne JSON** ; la
    forme est **stricte par entité** (un champ d'une autre table est refusé, une ligne
    cassée est rejetée, jamais réparée).
  - **Résolution** `resolveEntityTexts` : mêmes sémantiques de fallback que
    `pickLocalized` (chaîne réelle : derja_ar → ar → derja → fr), vide = rien de stocké,
    **jamais de valeur devinée**.
- **Tests** : `model.test.ts` (7) — registre (relecture, activation, ordre), lignes par
  entité (validation stricte), résolution et chaînes de fallback réelles (le test a été
  corrigé, pas le code : la chaîne de derja_ar donne la priorité à ar, conforme à
  `languageInfo`).
- **Suite** (au fil des incréments) : ports + adapters de persistance (collections par
  entité), sweep de migration des champs embarqués (sans perte, idempotent, traçable),
  suppression des champs et mécanismes `<champ>_<langue>` après vérification exhaustive,
  ids stables pour `RecipeStep`, branchement des consommateurs (recherche, SEO,
  backoffice, éditeurs).
