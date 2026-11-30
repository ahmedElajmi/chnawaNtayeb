# Campagne Q2 — fin de la voie B (lot F2) — 26/11/2026

## Objet

Qualification complète de la voie B (registre des unités : graine, persistance M1,
renommage M2 v1 → v2, branchement vivant F2-L2-c, changement protégé F2-L2-b) et des lots
croisés livrés dans la branche (`feature/f2-conversions-availability`, base `0c8712b`).

## État du code au moment de la campagne

- Branche : `feature/f2-conversions-availability`, 16 commits locaux au-dessus de
  `origin/develop` (`0c8712b`) ; tête : `1552152` (formatage Prettier des enregistrements
  d'évolution).
- 14 fichiers historiques non suivis : intacts (vérifié à chaque commit, 14/14).
- Aucun fichier temporaire dans les livrables (les scripts d'audit temporaires ont été
  exécutés puis supprimés).

## Commandes et résultats (sorties brutes : `.vitest/audit-f2-q2-2026-11-26/rapport.txt`)

| Contrôle | Commande | Résultat |
|---|---|---|
| Suite unitaire | `npx vitest run --project unit` | **1 244 passés / 8 skips préexistants** (124 fichiers) |
| Suite émulateur (réchauffée) | `NODE_OPTIONS=… FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_PROJECT_ID=demo-chnawa-f1 npx vitest run --project emulator` | **54/54** (4 fichiers) |
| TypeScript | `npx tsc --noEmit` | **8 erreurs DT-01 exactes** (gelées : 3× `measure-a1-fullcaps.ts`, 4× `measure-lot-F1.ts`, 1× `lotF1LegacyFixture.test.ts` l.192) — **aucune nouvelle erreur** |
| Lint | `npx oxlint src/ server/` | exit 0, zéro erreur/avertissement |
| Prettier (périmètre F2) | `npx prettier --check` sur tous les `.ts/.tsx` modifiés par la branche | **propre** |
| Architecture | `npx vitest run src/core/architecture.test.ts` | **15/15** |

## Écarts préexistants consignés (hors périmètre F2, présents à la base `0c8712b`)

- Prettier : `docs/roadmap.md`, `docs/evolutions/donnees-moteur/stock-entrees-sync/evolution.md`
  (reformaté dans la branche — enregistrement F2), `src/core/kitchen/elementSets.test.ts`,
  `src/infrastructure/local/localRepositories.test.ts` + documents historiques — dette
  consignée, **non corrigée** dans la branche F2 (pollution de diff évitée).

## Observations

- **Flake contractuel** : pendant la qualification du lot F2-L3 (§ 11.11), une exécution
  émulateur a rapporté 1 échec non reproduit ; le run complet relancé passe 54/54. L'anomalie
  documentée reste **ouverte** (jamais déclarée résolue).
- L'émulateur à froid reste sous protocole de réchauffage (anomalie ouverte, jamais close).

## Statuts (échelle à 5 dimensions)

1. Décision acceptée : oui (GO global F2 + consigne du 26/11).
2. Code présent : oui (lecture directe de l'arbre de travail).
3. Tests exécutés : oui (campagne Q2, ce rapport).
4. Code commité : oui (commits listés ci-dessus, vérifiés).
5. Livré/en vigueur : **non** (aucun environnement nommé — push/PR réservés).

## Suites à venir

- Q3 (pré-fusion) : campagne globale après la revue a1 du chef et les lots restants
  (équivalences backoffice, application des références validées).
