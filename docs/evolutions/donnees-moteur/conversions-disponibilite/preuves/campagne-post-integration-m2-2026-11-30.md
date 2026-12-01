# Campagne post-intégration M2 — rapport final (30/11/2026)

## 1. Ancre et périmètre

- **État testé** : `develop` @ **M2 `ecd35a2feb9cd9160c3dce05b75edcc17dcd9ee1`** (« Merge pull request #64 from ahmedElajmi/docs/f2-coherence-audit », parents `b74cdfdba` [M1, PR #63] + `6709aa38333137a1e369f202b5ad62c7bf0abf82` [mise à jour D avec develop]).
- **Lieu d'exécution** : arbre `docs-f2-coherence-audit` @ `6709aa3`, dont le contenu est byte-identique à M2 (`git diff 6709aa3 origin/develop` = 0 ligne) — aucune manipulation de branche.
- **Exécution** : chaque contrôle sous `NODE_OPTIONS="--require …/t7-guard.cjs [--require scripts/diagnostics/tmp-admin-cert-preload.cjs]"` (invocation Node directe — `npx`/npm corrompent `NODE_OPTIONS` sur cette machine) ; TypeScript via `node node_modules/typescript/bin/tsc`, Oxlint via `node node_modules/oxlint/bin/oxlint`, Prettier via `node node_modules/prettier/bin/prettier.cjs`.
- **Sorties brutes** : `.vitest/audit-post-integration-2026-11-30/` (arbre D, ignoré par Git) — aucune preuve antérieure écrasée (logs distincts par exécution, empreintes conservées individuellement).
- **Modalités GOées** : chaque étape (D6, PR #63, § 11.30, PR #64, diagnostics, campagnes B1/B2/B3) sous GO explicite du chef ; deux adaptations de tests D sous GO (voir § 3.1) ; aucune correction opportuniste.

## 2. Bilan des six contrôles comparés à la référence T7 (`f9c6a96`, 29/11)

| # | Contrôle | T7 | M2 | Verdict |
|---|---|---|---|---|
| 1 | Suite unitaire (`--project unit`) | 1 380 passés / 7 sautés / **1 échec gelé** (`unitAliasesRemoval`) | **1 389 / 7 / 1** (total 1 397 tests — les tests D intégrés s'ajoutent) | ✅ conforme — seul échec = `unitAliasesRemoval` (artefact d'archive `.vitest/audit-unit-aliases-2026-11-27/unit_aliases-before.json` absent, historique documenté) |
| 2 | Suites émulateur (`--project emulator`, espace jetable `t7-emulator-suite` exclusif) | 54/54 ×2 | **54/54 en exécution séquentielle** (`--no-file-parallelism`) ; 53/54 en parallèle (§ 5) | ✅ conforme en séquentiel |
| 3 | `tsc --noEmit` (binaire local) | 1 erreur = DT-01 | **1 erreur = DT-01 exacte** (`server/routes/lotF1LegacyFixture.test.ts(192,33)` TS2345 `StockSection`) | ✅ conforme |
| 4 | Oxlint | 2 erreurs = DT-02 | **2 erreurs = DT-02** : `src/core/units/targetModel.ts:23:47` (import `UnitDimension` inutilisé) ; `src/core/shared/entityId.test.ts:40:65` (paramètre `candidate` inutilisé — T7 : `42:8`, même fichier/règle/nature, position décalée par les hunks D du fichier) | ✅ conforme |
| 5 | Prettier `--check .` | 24 fichiers non conformes (DT-03) | **46 fichiers non conformes** (§ 6) | ⚠️ échec connu DT-03, périmètre étendu — jamais masqué |
| 6 | Garde d'architecture (`src/core/architecture.test.ts`) | 15/15 | **15/15** | ✅ conforme |

Statuts (échelle à 5 dimensions) : contrôles exécutés et logs conservés (dimension 3) sur l'état fusionné de `develop` (dimension 1 et 4 : M2 commité et vérifié sur `origin/develop`) ; la fonctionnalité F2 reste **ni intégrée en production ni livrée** (aucun déploiement).

## 3. Trajet de la campagne (chaque étape sous GO)

### 3.1 Contrôle 1 — deux échecs nouveaux, diagnostiqués, résolus sous GO

Premier run : 1 387 passés / **3 échecs** (`unitAliasesRemoval` gelé + 2 nouveaux) → **arrêt** → diagnostic lecture seule → cause commune : l'unité **`jaune`** (arbitrage D5 N4 du chef, introduite dans le seed dérivé par le commit C `f36297a`, sans ligne de correspondance — 36ᵉ unité héritée semée par M1, non résoluble par M4, gardée verbatim vivante ; cohérent avec l'espace appliqué `demo-chnawa-f2-wave1` où `units/jaune` est vivant). Qualification : **attentes de tests D obsolètes** (calibrées avant `f36297a`), **aucune régression d'implémentation**. Résolution sous GO — **2 fichiers de test uniquement** (+21/−11) : `server/migrations/unitRegistryMigration.test.ts` (36 lues / 35 converties / `unresolvable` = `{unit_id: 'jaune', reason: 'no-correspondence-line'}` explicite) et `server/storage/unitRegistrySeed.test.ts` (gate m5 : vivants non-`UNT_` exactement `['jaune']` ; tombstones et idempotence inchangés). Reprise : 1 389 / 7 / 1. **Ces deux adaptations de tests restent non commitées dans l'arbre de travail au moment du présent rapport** (décision de commit distincte attendue) — le contrôle 1 validé décrit donc M2 + ces deux adaptations.

### 3.2 Contrôle 2 — anomalie transactionnelle, caractérisée (§ 5)

Premier run parallèle : 53/54 → arrêt → relance : 53/54 (2/2, déterministe) → arrêt → diagnostic (§ 5) → caractérisation B1–B3 + option A (§ 5).

### 3.3 Contrôles 3–6 — exécutés directement, conformes au § 2.

## 4. Sauvegarde / restauration de l'émulateur (B1, B2, B3)

**Contexte** : l'émulateur standalone (jar `cloud-firestore-emulator-v1.19.8.jar`, lancé manuellement, sans `--export_on_exit`/hub) **ne persiste aucune donnée** — tout redémarrage détruit les cinq espaces protégés. L'export admin natif (`FirestoreAdmin/ExportDocuments`) est **UNIMPLEMENTED** dans ce mode (constaté, non contourné) ; `firebase emulators:export` exige le hub (absent). Méthode éprouvée : **snapshot REST du contenu intégral** (collections découvertes dynamiquement via `listCollectionIds`, champs bruts typés Firestore) + preuve de restaurabilité par rechargement dans un projet **jetable** distinct des cinq espaces.

| Espace | Collections | Documents | Types remarquables | Restaurabilité prouvée |
|---|---|---|---|---|
| `demo-chnawa-f1` | 10 (dont `auth`, `users`, `recipes`, `recipe_translations`) | 308 | null ×181, timestamp ×302 | — (référence) |
| `demo-chnawa-f2-m4-legacy` | 5 | 185 | — | — |
| `demo-chnawa-f2-categories-sweep` | 5 | 79 | null ×10 | **B1 : « CONTENT IDENTICAL (79 docs) »** vers `t7-restore-check-b1` |
| `demo-chnawa-f2-conversions-rehearsal` | 7 | 354 | **mapValue ×56, doubleValue ×203** | — |
| `demo-chnawa-f2-wave1` | 7 | 354 | **mapValue ×56, doubleValue ×212** | **B2 : « CONTENT IDENTICAL (354 docs) »** vers `t7-restore-check-b2` |

**B3 (GO explicite)** : vérification 5/5 des snapshots → arrêt du processus émulateur (PID 19612) → relance identique (`java -jar cloud-firestore-emulator-v1.19.8.jar --host=127.0.0.1 --port=8080`, nouveau PID 29680) → **restauration espace par espace : 5/5 « CONTENT IDENTICAL »** (308/185/79/354/354) → **empreintes [id, revision] 5/5 identiques à la référence**. Projets éphémères (`t7-emulator-suite`, `t7-restore-check-b1/b2`) disparus avec l'ancien processus, acceptés au GO ; les deux jetables de vérification n'ont pas été supprimés avant le redémarrage (ils ont cessé d'exister avec lui).

**Intégrité permanente** : empreintes des cinq espaces relevées **à chaque étape** (avant, ×4 vérifications intermédiaires, après restauration, après tests, après relance séquentielle) — **5/5 identiques à chaque relevé**, y compris après les campagnes de tests (les suites n'écrivent que dans `t7-emulator-suite`).

## 5. Caractérisation du comportement transactionnel (contrôle 2)

Échec nouveau post-intégration : `firestoreStore.test.ts > serialises concurrent transacts on the same document: no read-merge-write loses a section` — `Error: 3 INVALID_ARGUMENT: Transaction is invalid or closed` (levée par la machinerie de reprise du SDK, avant tout verdict métier).

| Exécution | Émulateur | Résultat |
|---|---|---|
| T7 (28/11, suite parallèle ×2) | ancien | 54/54 |
| Suite complète parallèle ×2 (M2) | ancien | **53/54 (2/2)** — même échec |
| Fichier isolé | ancien | 25/25 ✅ |
| Suite complète parallèle (B3) | **neuf**, espaces restaurés | **53/54** — même échec |
| Fichier isolé (B3) | neuf | 25/25 ✅ |
| **Suite complète séquentielle (`--no-file-parallelism`, option A)** | neuf | **54/54 ✅** |

**Conclusions autorisées** : le redémarrage de l'émulateur **n'élimine pas** l'échec ; le facteur déterminant est le **parallélisme entre fichiers** (workers vitest) ; la désactivation du parallélisme **évite l'échec dans cette campagne**. Le chemin transactionnel applicatif (`firestoreStore.ts`, `contract.ts`, `identity.ts`, `watermark.ts`, `conflicts.ts`, `gateway.ts`, `validation.ts`, les deux fichiers de test) est **inchangé sur les deux voies depuis la base `aa14f5a`** — aucune régression d'implémentation démontrable. **La cause interne du SDK n'est pas identifiée** et n'est pas prétendue l'être. Le précédent documenté (floqué one-off T1/T2, même signature) reste dans l'historique ; ici l'échec était systématique en parallèle, jamais en isolé ni en séquentiel.

## 6. Analyse Prettier (contrôle 5) — faits et incertitudes

- **T7 : 24 fichiers** non conformes (DT-03) ; **M2 : 46 fichiers** (log `.vitest/audit-post-integration-2026-11-30/prettier-check.log`).
- **10 communs** T7∩M2.
- **36 supplémentaires dans M2** (décompte vérifié sur les listes réelles des deux logs) : **4 fichiers code** — `server/migrations/unitRegistryMigration.test.ts` (modifié par D depuis la base) et les 3 tests des reformats B2-bis (`elementSets.test.ts`, `entityId.test.ts`, `localRepositories.test.ts`, non modifiés depuis la base : le reformat B2-bis n'existe que non-commité sur l'arbre C, l'état committé est non conforme) ; **32 documents** — dont **5 modifiés par D depuis la base** (`conversions-disponibilite/evolution.md`, `roadmap.md`, `solution/backoffice.md`, `solution/interface.md`, `solution/produit.md`) et **27 au contenu identique sur les deux voies depuis la base** (20 `evolution.md` d'autres familles + `bilan-etape-b.md`, l'encyclopédie, 4 documents `solution/*` + `references/LISEZMOI.md`). **Ces 36 ne sont pas qualifiées de 36 régressions introduites par l'intégration.** Point d'écart inexpliqué et consigné : les 27 documents au contenu identique (plus les 3 tests) **étaient déjà présents à l'identique sur l'arbre C de T7** — même version de Prettier (3.9.10 sur les deux arbres), même `.prettierrc.json` (blob `b8fab9bd` identique) — et **n'étaient pas signalés par le log T7** ; la raison de cette divergence d'exécution reste à établir dans la campagne dédiée (l'attribution fichier par fichier, méthode `prettier-attribute.cjs` de T7, n'a pas été re-exécutée dans cette campagne).
- **14 disparus** (présents dans T7, conformes dans M2 : `container.ts`, `CatalogAdmin.ts`, `UnitRegistryStore.test.ts`, `costEstimate.test.ts`, `quantitative.*`, `conversionService.test.ts`, `persistence.ts`, `registrySeed.test.ts`, `backofficeTexts.ts`, `EnginePages.tsx`, `sections.tsx`, `RecipeDetailModal.tsx`, `paths.ts`) — **cause non établie** ; l'hypothèse d'une normalisation fin de ligne (CRLF/LF) n'est **pas démontrée** et n'est pas retenue sans preuve. Les 14 disparus et les 27 identiques non signalés à T7 (supra) dessinent le même écart : deux exécutions de la même commande, même version, même configuration, sur des contenus identiques — donnant des listes différentes ; à établir dans la campagne dédiée de dette.
- **DT-03 reste gelée** : aucun reformatage appliqué ; qualification définitive reportée à la campagne dédiée (DT-01/02/03).

## 7. Dettes gelées — état à la clôture de la campagne

| Dette | État T7 | État M2 (campagne) |
|---|---|---|
| DT-01 (TypeScript) | 1 erreur (`lotF1LegacyFixture.test.ts(192,33)` TS2345) | **identique** |
| DT-02 (Oxlint) | 2 erreurs (`targetModel.ts:23`, `entityId.test.ts:42→40`) | **identique** |
| DT-03 (Prettier) | 24 fichiers | 46 fichiers (§ 6) — campagne dédiée reportée |
| `unitAliasesRemoval` | 1 échec gelé (artefact d'archive absent) | **identique** |

Aucune correction de dette appliquée pendant la campagne ; toutes restent distinctes des résultats courants et jamais masquées.

## 8. Conclusions et limites

1. **La campagne post-intégration est conforme** : sur M2 (+ 2 adaptations de tests D sous GO), les six contrôles reproduisent le profil T7 — 5 conformes, Prettier en échec connu (périmètre étendu), sans régression de code démontrée.
2. **L'intégration C+D est validée par les tests** : le seul conflit sémantique de la fusion (`resolveName` → contrat C) a été résolu par adaptations sous GO, et la seule divergence de contrat révélée à l'exécution (`jaune`) a été qualifiée d'attente de test obsolète — cohérente avec l'espace appliqué Wave 1.
3. **Limites** : (a) les deux adaptations de tests D ne sont pas commitées (décision distincte) ; (b) l'invocation séquentielle de la voie émulateur est une mesure d'**invocation de campagne**, pas un correctif — le correctif durable (option B) reste sous GO distinct ; (c) la cause interne SDK du comportement transactionnel reste inconnue ; (d) l'attribution Prettier fichier par fichier et la cause des 14 « disparus » restent à établir dans la campagne de dette ; (e) les points ouverts F2 antérieurs (collisions de catégories sur arbres réels, « c.à.s / L », livraison Wave 1 sur un autre espace) restent ouverts, hors périmètre.
4. **Aucun déploiement** ; « intégration dans `develop` » ≠ « livraison en production ».

## 9. Artefacts et preuves (`.vitest/audit-post-integration-2026-11-30/`, arbre D, ignoré par Git)

`unit-run.log` (run final vert 1 389/7/1) · `firestoreStore-targeted.log` (25/25) · `emulator-run.log` (53/54 parallèle, émulateur neuf) · `emulator-run-1-flake.log` / `emulator-run-2-flake.log` (53/54 parallèle, émulateur ancien) · `emulator-run-sequential.log` (54/54) · `architecture-run.log` (15/15) · `tsc.log` · `oxlint.log` · `prettier-check.log` · `fingerprints-before/check1-4/-reference/-after-restore/-after-tests/-after-sequential.json` · `backup-restore.cjs` + `fingerprints.cjs` (outils jetables, jamais commités) · `full-*-snapshot.json` (5 espaces, contenu intégral).

*Statuts : rapports committés (4), tests exécutés (3) ; commit du présent rapport et des adaptations de tests : sous GO distinct.*
