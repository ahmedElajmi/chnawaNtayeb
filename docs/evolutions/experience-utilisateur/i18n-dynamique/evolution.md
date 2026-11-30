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

| Id                              | Décision                                                                                                                        | Statut                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Orientation multilingue validée | registre en base + tables relationnelles = cible ; champs `<champ>_<langue>` + `LANGUAGES` = convention en vigueur en attendant | VALIDÉE (orientation) — rien d'implémenté |
| D-15                            | Relecture native des traductions (`assets/cn/i18n.js` des maquettes, 4 langues) avant implémentation                            | OUVERTE 🚩                                |
| A.3 (ouvert)                    | id de lot de cette évolution                                                                                                    | **à arbitrer** (ou statut sans id assumé) |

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

| Entité                              | Propriétés localisées                                                                               | Langues                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `Recipe`                            | `name`, `description`, `chef_tip`                                                                   | fr, derja, ar + variante derja_ar (facultative) |
| `RecipeStep` (imbriqué)             | `instruction`                                                                                       | 4                                               |
| `Ingredient`                        | `name`                                                                                              | 4                                               |
| `ContentCategory` (les deux arbres) | `name`                                                                                              | 4                                               |
| `UnitInfo` (units)                  | `description` (+ nom à venir : registre des unités F2)                                              | 4                                               |
| Région (comptes)                    | `name`                                                                                              | fr, ar (2 seulement)                            |
| Hors périmètre                      | noms/notes des listes de courses (texte libre utilisateur), textes d'interface (catalogues du code) | —                                               |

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
générateur dès leur création. **Préfixes `TRA_`/`LNG_` non validés** : ils anticipent
l'architecture i18n globale (§ 13.2) qui n'est **pas encore implémentée ni validée** ; si
le modèle retenu diffère, le générateur est ajusté au modèle validé, jamais l'inverse.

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

### 13.4 Persistance en base et sweep de migration (26/11/2026)

**Collections enregistrées** (code présent, tests exécutés ; non commité en attente
d'autorisation) : 7 entrées dans le registre du stockage (`server/storage/collections.ts`)
— `recipe_translations`, `recipe_step_translations`, `ingredient_translations`,
`category_translations`, `unit_translations`, `region_translations` (une ligne par
entité+langue, colonnes typées, lecture publique / écriture éditeur, relecture stricte
par le core à chaque service) + `languages` (id = code) ; règles Firestore ajoutées (même
garantie que les autres collections du registre : `canPublish()` + `isValidId` + écriture
versionnée). Les routes génériques `/api/data/:name` les servent sans endpoint dédié.

**Forme persistée** (`src/core/i18n/persistence.ts`) : `TranslationDoc` (enveloppe
versionnée, clé logique (entity_id, language), id physique déterministe
`TRA_<entityId>-<lang>` reconstruit par la même migration qui réécrira les références
d'entités), relecture stricte (marqueurs `revision`/`deleted` transportés, ligne cassée
rejetée), `LanguageRegistryDoc` (id = code, identité inamovible), résolution
`resolveTranslationDocTexts` via la chaîne partagée. **Clé de décision ouverte** : l'id
physique déterministe (naturel pour SQL, clé primaire composée (entity_id, language))
est proposé — à valider avec le modèle final (les ids techniques générés restent réservés
aux entités du registre) ; le sweep réécrit les ids physiques si le modèle final diffère.

**Sweep de migration** (`src/core/i18n/sweep.ts`) : extraction pure des champs embarqués
vers les lignes de traduction — `extractEntityTranslations` (une ligne par langue portant
au moins un texte, valeurs tronquées aux espaces, `derja_ar` optionnel, idempotent) et
`checkEntityTranslations` (vérification **sans perte** champ par champ et langue par
langue : `missing` / `different` / `invented`, deux lignes de même langue jamais
tolérées) — la phase de suppression des anciens champs n'est autorisée que lorsque la
vérification est verte pour **chaque** élément (exigence du chef, § 13.1). Périmètre :
Recipe (name, description, chef_tip → tip), Ingredient (name), ContentCategory (name),
UnitInfo (label = nom fr, descriptions par langue), Region (name fr/ar). **Reporté** : les
`RecipeStep` restent sans sweep tant que les étapes n'ont pas d'identifiant stable
(évolution additive du modèle `RecipeStep`, § 13.1).

**Tests** : persistence 13, sweep 9 (extraction par entité, idempotence, vérification
missing/different/invented, doublons), collections serveur 4 ; suite unitaire complète
**1 279 passés / 8 skips préexistants** ; tsc = **8 erreurs DT-01 exactes** ; oxlint 0 ;
Prettier propre. **Décision ouverte signalée** : pour les régions, la chaîne de fallback
partagée donne le nom français avant le nom arabe pour la derja — le commentaire historique
`Region` annonçait un repli vers l'arabe ; à trancher (sémantique commune vs repli
historique) avant le branchement des consommateurs.

### 13.5 Identifiants stables des étapes de recette (26/11/2026)

**Évolution additive** (code présent, tests exécutés ; non commité) : `RecipeStep.id?: string`
— **optionnel** : les étapes historiques sans identifiant restent valides et lisibles ;
`normalizeSteps` **conserve** l'identifiant d'une étape qui survit au filtrage (la
renumérotation ne le touche pas) ; `assignStepIds(steps, newId)` (générateur **injecté**,
cœur pur) n'attribue un identifiant qu'aux étapes qui en manquent — une étape éditée garde
son identité et les traductions déjà stockées ne deviennent jamais orphelines. Préfixe
**`STP_`** pour les étapes (correction du chef, 26/11 : distinction stricte des types
d'entités — `REC_` reste réservé aux recettes ; `recipeStep: 'STP'` ajouté au registre
des préfixes du générateur centralisé).

**Sweep des étapes** (`extractRecipeStepTranslations` / `checkRecipeStepTranslations`) :
extraction et vérification sans perte des instructions, **clé = identifiant stable de
l'étape** ; les étapes sans identifiant sont **comptées et sautées, jamais devinées** —
la phase de migration attribue d'abord les identifiants (`assignStepIds`), puis
ré-extrait. Reporté jusqu'ici, ce sweep devient possible.

**Tests** : validation 3 nouveaux (identifiants conservés, attribution ciblée), sweep 2
nouveaux (étapes étiquetées/comptées, vérification sans perte) ; suite unitaire
**1 283 passés / 8 skips préexistants** ; tsc = **8 erreurs DT-01 exactes** ; Prettier
propre ; `git diff --check` propre.

### 13.6 Unicité globale des ids de régions — Option 2 (26/11/2026)

**Décision du chef (26/11)** : corriger le **modèle** plutôt qu'accepter un identifiant
composite propre au sweep — l'id d'une `Region` est **globalement unique** entre tous les
pays (une identité partout : modèle, tables i18n, adaptateurs, cible SQL) ; la relation
région-pays reste **explicite** (une région appartient à exactement un pays ;
`region_translations` référencera aussi ce pays).

**Livrés** (commit `8bbf4ef`) :

- **Cœur** (`src/core/accounts/regionIds.ts`, nouveau, pur) : plan déterministe et
  **symétrique** — un id porté par ≥ 2 pays est qualifié `<pays>_<regionId>` (minuscules)
  dans **tous** les porteurs ; ids uniques inchangés ; correspondance explicite
  `old_id → new_id` par pays ; **aucune résolution arbitraire** : un id qualifié en
  collision ou hors forme (`^[a-z0-9_-]{1,40}$`) est signalé `unresolvable` (raison
  `collision`/`shape`), le pays reste intact pour décision du chef. 6 tests.
- **Parser de liste** (`countries.ts`) : les pays portant un id de région ambigu sont
  **rejetés en liste** (deux passes, indépendant de l'ordre ; règle C3 — jamais réparé,
  la migration attribue les nouveaux ids).
- **Contrat** (`types.ts`) : unicité globale documentée sur `Region`.
- **Migration serveur** (`server/migrations/regionIdMigration.ts`, nouveau) : plan
  **persisté** (collection `migration_region_ids`, lecture admin / écriture éditeur —
  déclaration + règles Firestore) puis **réutilisé en reprise** ; réécritures
  **atomiques par pays** (`transact`) ; **adresses utilisateur remappées** ; noms jamais
  touchés ; **vérification finale** d'intégrité (aucun id encore porté par 2 pays).
  4 tests (collisions, exécutions répétées, reprise après interruption, cas non
  résoluble préservé, sweep i18n post-migration sans divergence).

**Campagne émulateur réelle** (espace isolé `demo-chnawa-i18n-sweep`, adaptateur
Firestore réel — rapport `preuves/lot-i18n-region-ids-campagne-2026-11-26.md`) :
453 régions renommées dans 32 pays, 0 non résoluble, 0 collision restante ; re-sweep :
906 lignes écrites (les 578 refusées de la campagne 2 incluses, chacune avec le nom de
son propre pays), RUN 2 = 0 écriture ; **vérification exhaustive 939/939 régions,
1 878 lignes, 0 manquante, 0 fausse**. **Anomalie documentée** : 328 lignes orphelines
(164 anciens ids, contenu du « premier rédacteur » de la campagne 2) restent en base —
le sweep ne détruit pas par conception ; nettoyage soumis à décision du chef.

**Qualification** : code présent et **commité** (`8bbf4ef`) ; tests exécutés (1 302
unitaires passés / 8 skips ; campagne réelle) ; **non livré** (espace de campagne
uniquement ; données réelles du chef non migrées — décision distincte) ; aucun push /
PR / merge / release / déploiement.
