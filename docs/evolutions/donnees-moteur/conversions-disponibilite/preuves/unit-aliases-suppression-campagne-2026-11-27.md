# Campagne de suppression de `unit_aliases` — espace isolé (2026-11-27)

**Autorisation** : commit `084ef73` (migration + tests, 3 fichiers exactement, 0 hors
périmètre) puis GO final du chef — exécution sur `demo-chnawa-i18n-sweep` **uniquement**,
via l'émulateur (garde : refus hors `FIRESTORE_EMULATOR_HOST`).

## Résultats — tous les contrôles passés (campagne OK)

| Contrôle | Résultat |
|---|---|
| Environnement | émulateur `localhost:8080`, projet épinglé `demo-chnawa-i18n-sweep` ; sauvegarde re-vérifiée (projectId + 21 lignes) |
| État initial | `unit_aliases` 21 / `units` 35 / `unit_dimensions` 2 / `unit_translations` 35 / `ingredient_units` 0 (archivé : `state-before-removal.json`) |
| Suppression au contrat | **21 documents lus, 21 marqueurs de suppression publiés**, marqueur de complétion `ALIASES_REMOVAL_COMPLETED` écrit en dernier (`removal-report.json`) |
| Purge physique (adaptateur admin, émulateur) | **21 documents supprimés** — collection vide |
| **`unit_aliases` après** | **0 document** (marqueurs compris) |
| `units` / `unit_dimensions` / `unit_translations` | **35 / 2 / 35, inchangés octet par octet** (comparaison des dumps avant/après) |
| `ingredient_units` | **0, inchangé** |
| Marqueur de complétion | **présent** (`migration_unit_ids/ALIASES_REMOVAL_COMPLETED`, `removed_count: 21`) |
| Seconde exécution | **`alreadyCompleted: true`, 0 écriture** (`removal-report-run2.json`) |
| Modifications collatérales | **aucune** (contrôle byte-stable sur les 4 collections hors périmètre) |

Anomalies : **aucune** — aucun contrôle n'a échoué, aucune interruption, aucune correction
destructive.

## Artefacts

`.vitest/audit-unit-aliases-2026-11-27/` : `unit_aliases-before.json` (sauvegarde de
restauration, 21 lignes verbatim), `state-before-removal.json`, `removal-report.json`
(21 documents retirés, rollback possible), `state-after-removal.json`,
`removal-report-run2.json`, `removal-dossier.json` (couverture 21/21).

## Statuts

Implémentation + tests + exécution : commités/exécutés (émulateur, espace isolé).
**Non livré** en production : toute exécution sur un autre espace exige l'inventaire
préalable et l'autorisation explicite du chef. Nettoyage des commentaires et de la
documentation : incrément distinct à venir. Aucun push/PR/merge/release/déploiement.

## Structure restante (mécanisme de remplacement, rien de persisté)

Résolution stricte : id / code / symbole / noms localisés i18n du registre central +
jetons d'alias runtime dérivés des tables du code (`gr`, `litre`, `litres` → tests
`registrySeed.test.ts`) — aucune collection, table ou infrastructure d'alias persistée.
