---
domaine: synchronisation-cuisine
niveau: preuve (3)
nature: rapport de campagne — clôture des lots S1/S2 (stock unifié)
date: 2026-12-02
auteur: session d'exécution DeepAI Code, sous GO global du chef
---

# Rapport de campagne — clôture S1/S2 (stock unifié), 02/12/2026

## 1. État du code au moment de la campagne

- Branche de travail `feature/stock-model-guards` @ `5a99048` (L1–L4 commités, PR #66 ouverte, CLEAN, non fusionnée).
- Arbre de travail : 61 fichiers S1 (non commités) + doc F3 + 2 fichiers S2 ; résidus non suivis présents au début de la campagne, deux fichiers de tests résiduels supprimés **pendant** la campagne (voir § 5).

## 2. Comparaison F2 avant/après S1 (moteur de matching)

- **Baseline avant S1** : trio F2 (availability, quantitative, engine) **3 fichiers / 87 tests / 0 échec** (11:15) + `npm run diagnose:matching` complet (119 recettes / 118 ingrédients, rôles 238/482/523, 6 scénarios frigo) — copies archivées : `preuves/tests-before.txt`, `preuves/diagnose-before.txt` (source `%TEMP%/chnawa-stock-backup/f2-baseline/`).
- **Rejoue après S1** : trio F2 **3 fichiers / 76 tests / 0 échec** (16:03) + diagnostic rejoué par copie temporaire passant les 5 staples de l'ancien preset placard dans la liste de présence unifiée — copies archivées : `preuves/tests-after-s1.txt`, `preuves/diagnose-after-s1.txt`.
- **Verdict (validé par le chef)** : verdicts, scores, manquants et substitutions **identiques** ; seul `present_used` diffère (staples comptés dans le stock unifié — écart accepté, AR-S1-1) et 2 paires ex-æquo intra-tier inversées. Compartiment épuisé non ensemencé dans `indexStockEntries` (AR-S1-2, équivalence fonctionnelle vérifiée). **Aucune correction moteur appliquée en S1** — les deux écarts sont consignés ouverts dans `../../moteur-matching/evolution.md` (AR-S1-1/AR-S1-2, OUVERTES ⏳ dossier F3).
- **11 tests F2 retirés** : 9 × `availability.test.ts` + 2 × `quantitative.test.ts` — tous adhérents au concept supprimé (`mode`/`location`, projection frigo/placard) ; aucune valeur attendue des tests conservés modifiée, sauf l'attente du compartiment épuisé (AR-S1-2, acceptée).

## 3. S2 — harnais DataStore aligné sur les sections réellement acceptées

- `server/storage/contract.ts` (clé `pantry` → `groceryLists`, liste de 6 pushes `fridge`/`pantry` → `stock`/`groceryLists`, `groceryList`/`groceryMeta` **conservées**) et `server/storage/contention.test.ts` (liste → `favorites`/`stock`/`weeklyPlan`/`groceryLists`).
- Suites `server/storage` projet unit : **10 fichiers / 106 passés / 7 sautés (SQL conditionné) / 0 échec**.
- Incident passager pendant l'exécution : premier attendu trié erroné (`groceryMeta` avant `groceryLists`) → 2 échecs sur les 2 backends, corrigé immédiatement ; le diff final ne contient pas l'état intermédiaire. **Validé sans réserve par le chef.**

## 4. Campagne finale du 02/12/2026 (après suppression des résidus et correctif harnais Firestore)

| Campagne | Commande | Résultat |
|---|---|---|
| Lane unitaire complète | `npx vitest run --project unit` | **139 fichiers passés / 1 ignoré — 1 368 passés / 0 échec / 8 sautés** (7 scénarios SQL conditionnés + 1 placeholder `tmp-debug.test.ts`, résidu) |
| Harnais DataStore mémoire + SQLite | `npx vitest run server/storage --project unit` | 10 fichiers — 106 passés / 0 échec / 7 sautés |
| Lane emulator complète | `npx vitest run --project emulator` (env `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_PROJECT_ID=demo-chnawa-final`) | **4 fichiers / 51 tests / 51 passés / 0 sauté / 0 échec** |
| Convergence stock sur Firestore | `kitchenStockConvergence.test.ts`, backend firestore emulator | **12/12 passés** (8 passés sur mémoire+SQLite déjà avant ; 4 scénarios Firestore désormais exécutés) |
| `tsc --noEmit` | global | **0 erreur hors `scripts/diagnostics/*`** (résidus non suivis gelés) |
| Oxlint | global | 2 erreurs préexistantes (`src/core/units/targetModel.ts`, `src/core/shared/entityId.test.ts`) ; avertissements résidus `scripts/diagnostics/*` ; avertissement `hooks.ts:70` **préexistant** (ligne identique à HEAD) |
| Prettier | fichiers du périmètre + docs modifiés | **conforme** |

Sorties brutes : `.vitest/audit-stock-unification-2026-12-02/` (`unit-full-lane.txt`, `storage-memory-sqlite.txt`, `emulator-full-lane.txt`, `tsc-noemit.txt`, `oxlint.txt`, `git-status-final.txt`, `preuves/`).

## 5. Diagnostic et correction du harnais Firestore (lot § 3 du GO)

- **Cause identifiée** : les suites Firestore n'étaient pas exécutées pour **deux raisons distinctes**. (a) Les variables `FIRESTORE_EMULATOR_HOST` / `FIREBASE_PROJECT_ID` n'étaient pas positionnées au lancement (invocation documentée dans `docs/solution/qualite-tests.md` l. 70) ; l'émulateur tournait déjà sur `127.0.0.1:8080`. (b) `kitchenStockConvergence.test.ts` initialisait son app avec un **faux certificat** (`cert({clientEmail, privateKey: 'x'})`) que firebase-admin 14 refuse à l'init (OpenSSL `1E08010C:DECODER routines::unsupported`).
- **Correction minimale appliquée (harnais uniquement)** : init **projectId seul** (canal no-auth de l'émulateur), pattern déjà documenté dans `firestoreStore.test.ts` ; import `cert` retiré. **Aucune dépendance modifiée, aucun code de production touché, aucune réouverture S1/S2.**
- Résultat : 51/51 sur la lane emulator (première exécution complète de Firestore de l'histoire du chantier, émulateur de caractérisation — la confirmation production reste du ressort de la répétition générale 1.5).

## 6. Disposition des fichiers de tests résiduels (lot § 2 du GO)

- **`a1debug.test.ts`** (racine, **non suivi**) : vérifié (statut, absence de référence croisée, scénarios adhérents à l'ancien modèle à emplacements `presenceEntryId(loc, id)` déjà couverts par les tests de caps du modèle unifié) puis **supprimé définitivement**.
- **`server/routes/lotF1LegacyFixture.test.ts`** (**suivi**, commité en `a1e4da8`, lot F1/D2) : vérifié (2 tests adhérents à la projection legacy supprimée par décision zéro-héritage, aucune référence croisée) puis **supprimé** — la suppression sera **commitée** dans la séquence d'intégration (arbre Git).
- Après suppression : lane unitaire **0 échec** (les 3 échecs résiduels ont disparu, comptes inchangés par ailleurs). Aucun autre fichier non suivi touché (22 non-suivis restants = résidus préservés + nouveau dossier `listes-de-courses/`).

## 7. Intégration Git (lot § 4 du GO, 02/12/2026)

1. **PR #66 fusionnée dans `develop`** (GitHub, merge commit — jamais squash/rebase) : merge commit **`231692e`** (parents `4e2dadb` + `5a99048`), PR `MERGED` à 18:32 UTC ; branche locale `feature/stock-model-guards` supprimée après bascule du worktree.
2. **`develop` local aligné strictement en fast-forward** sur `origin/develop` = `231692e` (vérifié ancêtre).
3. **Nouvelle branche de travail `feature/stock-unification` créée depuis `develop` @ `231692e`** (le diff `5a99048 → 231692e` étant vide, les modifications non commitées ont été transportées sans conflit), **5 commits** créés avec staging explicite fichier par fichier (jamais `git add .`/`-A`) :
   - `534d498` — refactor(stock): unify the fridge and pantry into a single location-free Stock model (60 fichiers, +968/−2 475) ;
   - `8cfe048` — test(storage): align the DataStore harness kitchen sections with the unified model (2 fichiers) ;
   - `736f208` — test(kitchen): rewrite the stock convergence suite and unblock the Firestore harness (1 fichier, réécriture S1 + init projectId seul) ;
   - `752d63a` — test(stock): remove the obsolete legacy projection tests (suppression de `lotF1LegacyFixture.test.ts`) ;
   - `4fa9888` — docs(stock): archive the S1/S2 closure campaign and carry the F3 arbitrations (2 evolution.md + preuve de campagne + nouveau dossier listes-de-courses).
4. **Campagne finale rejouée sur l'arbre commité** : unitaire **1 368 passés / 0 échec / 8 sautés** ; emulator **51/51** ; `tsc` **0 erreur hors résidus** ; Prettier conforme sur les 68 fichiers du delta. Delta total branche vs `develop` : **68 fichiers, +1 208/−2 813**.
5. **Non exécuté (réserve de périmètre)** : push de `feature/stock-unification` et création de sa PR — non autorisés par le GO (autorisation distincte requise). La réinitialisation des données reste hors périmètre (GO futur distinct).

## 8. Conclusion

Chantier Stock (L1–L4 + S1 + S2) : implémentation terminée, validations au vert sur les deux voies, réserves techniques levées (harnais Firestore) ou closées (résidus). La réinitialisation des données de développement/test reste **hors périmètre** (GO distinct futur). Preuves de cette campagne uniquement — la politique de conservation (AR-6) s'applique.
