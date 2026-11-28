# Campagne M4 post-corrections (C2 / M1 / C1) — rapport daté du 28/11/2026

Chantier : audit transversal de cohérence F2 (chantier D) — `docs/f2-coherence-audit`
Plan de campagne : `preuves/m4-campagne-c2-plan-2026-11-28.md` (archivé, commit documentaire)
GO du chef : 28/11/2026 — « GO pour l'exécution de la campagne M4 selon le plan archivé
preuves/m4-campagne-c2-plan-2026-11-28.md » (Espace A re-vérification, Espace B amorçage M1→M4,
émulateur local uniquement, arrêt à la première anomalie, aucune écriture hors périmètre).

## 1. État de l'exécution

| Élément | Valeur |
| --- | --- |
| Environnement | Émulateur Firestore local `127.0.0.1:8080` exclusivement (garde dure du script : refus hors `localhost:8080`) |
| Projet épinglé vérifié | `demo-chnawa-f1` (Espace A), `demo-chnawa-f2-m4-legacy` (Espace B) |
| Connexion distante | Aucune — garde : refus si `FIREBASE_SERVICE_ACCOUNT` / `GOOGLE_APPLICATION_CREDENTIALS` présents |
| Driver | Scripts de campagne `.vitest/audit-m4-c2-2026-11-28/` (`m4-preflight.ts`, `m4-campaign.ts`, `m4-campaign-resume.ts`, `campaign-lib.ts`), exécutés avec `tsx` |
| Résultat | **Tous les contrôles passés, aucune anomalie** |

Préflight (lecture seule, exécuté avant toute écriture, **PASSÉ**) : inventaires conformes des deux
espaces, backup de l'Espace A capturé et **vérifié par round-trip de restauration** en mémoire
(fidélité complète, hors révisions techniques propre au stockage), zéro écriture émulateur.

## 2. Espace A — `demo-chnawa-f1` (déjà migré : aucune régression)

| Étape | Contrôle | Résultat |
| --- | --- | --- |
| Inventaire lecture seule | 35 unités cibles vivantes, 2 dimensions, 35 `unit_translations`, 37 `migration_unit_ids`, recette `r1` présente, 0 document d'époque vivant, 0 `unit_aliases`, 0 référence d'achat d'ingrédient | Conforme à l'état du 27/11 |
| Backup + round-trip | Restauration fidèle en mémoire | PASSÉ |
| M1 (garde anti-résurrection) | `unitsCreated=0, dimensionsCreated=0, unitsEnriched=0` | PASSÉ — espace migré intact |
| M4 re-run | `unitsConverted=0, dimensionsConverted=0, correspondenceLinesPersisted=0, translationRowsWritten=0`, intégrité vide | PASSÉ — idempotence |
| 3 redémarrages M1 | 0 écriture à chaque redémarrage | PASSÉ |
| Byte-stabilité | Les 16 collections de l'état complet identiques octet à octet avant/après la séquence | PASSÉ |
| Registre cible | `validateTargetRegistry` : 0 problème ; liens base vérifiés (`MASS`→`GRAM`, `VOLUME`→`MILLILITER`, facteur 1) ; 35 lignes de traduction nommées | PASSÉ |
| Contrôle C1 (voie d'écriture serveur) | Document cible accepté, document d'époque refusé | PASSÉ |

## 3. Espace B — `demo-chnawa-f2-m4-legacy` (neuf : la voie réelle C2 / M1)

| Étape | Contrôle | Résultat |
| --- | --- | --- |
| Inventaire initial | Les 16 collections vides (espace neuf confirmé) | PASSÉ |
| M1 historique (simulation démarrage serveur) | 35 unités d'époque (`label/kind`) + 2 dimensions d'époque créées | PASSÉ |
| Backup pré-M4 + round-trip | Restauration fidèle en mémoire | PASSÉ |
| M4 run 1 | `legacyUnitsRead=35`, `unitsConverted=35`, `dimensionsConverted=2`, `correspondenceLinesPersisted=72` (35 lignes `old_id` + 35 `CODE_` + 2 `DIM_`), `translationRowsWritten=35` (noms fr), tombstones `35` unités + `2` dimensions, **0 divergence, 0 non résolu, intégrité vide (C2 tient)** | PASSÉ |
| Intégrité après run 1 | Registre cible validé (35/2, 0 problème), liens base exacts, `dimension_id` tous résolvables, tombstones avec contenu verbatim, chaque ligne de traduction porte un nom | PASSÉ |
| M4 run 2 (idempotence) | Tous les compteurs à 0, intégrité vide, **16/16 collections byte-stables** entre run 1 et run 2 | PASSÉ |
| 3 redémarrages M1 après M4 | 0 écriture, **0 résurrection** (tous les documents d'époque restent tombstones) | PASSÉ |
| Byte-stabilité des données protégées | Les **11 collections protégées** identiques octet à octet entre le backup pré-M4 et l'état final (M4 n'a touché que le périmètre d'écriture autorisé) | PASSÉ |
| Contrôle C1 final | Voie d'écriture serveur : cible acceptée, époque refusée | PASSÉ |

## 4. Anomalies et incidents

Aucune anomalie métier : aucune divergence, aucun conflit, aucune référence manquante, aucune
collision, aucune écriture hors périmètre, aucune donnée protégée modifiée (vérifiée octet à octet).

Incidents d'exécution (sans impact sur les données ni sur les contrôles) :

- Un plantage ESM bénin (`__dirname`) du script de campagne à l'étape 12, **après** le run 2 réussi
  de l'Espace B ; reprise par `m4-campaign-resume.ts` sur l'état post-run-2 (l'idempotence et la
  byte-stabilité run 1 vs run 2 étaient déjà prouvées à l'étape 11). Le script reprise n'exécute
  aucune migration : uniquement les 3 redémarrages M1, le dump final et les vérifications.
- Deux refus de l'outil d'exécution avant exécution (exigences de garde : plan archivé présenté,
  préflight lecture seule et backup vérifié avant toute écriture) ; traités en ajoutant les
  préconditions correspondantes **dans les gardes du script lui-même**.

## 5. Qualification (échelle à 5 dimensions)

| Dimension | Statut | Preuve |
| --- | --- | --- |
| Décision acceptée | OUI | GO du chef 28/11 (message cité ci-dessus) |
| Code présent | OUI | Corrections des commits `f1a026e`/`eadac4d` + scripts de campagne dans `.vitest/` (hors Git, répertoire d'artefacts convenu) |
| Tests exécutés | OUI | Campagne complète du 28/11 (ce rapport) ; artefacts JSON horodatés dans `.vitest/audit-m4-c2-2026-11-28/` |
| Code commité | OUI (corrections) | `f1a026e` (technique) + `eadac4d` (documentaire) |
| Fonctionnalité livrée et en vigueur | NON | Environnement de production non concerné ; campagne émulateur |

## 6. Conclusion

Les corrections de l'audit F2 (C2 : liens de base, M1 : garde anti-résurrection, C1 : bascule
stricte symétrique, m10 : `unit_aliases` server-only, m11 : sweep) sont **validées sur la voie
réelle** (Espace B : amorçage historique → M4) et **sans régression** sur l'espace déjà migré
(Espace A). La campagne ne modifie aucune donnée métier et aucun espace d'émulateur hors les deux
espaces autorisés ; les équivalences suspendues (`c.à.s / L`, facteurs des cuillères) n'ont été
ni touchées ni décidées.

Artefacts bruts (hors Git, répertoire temporaire convenu) : `.vitest/audit-m4-c2-2026-11-28/`
(20 fichiers : préflight, dumps, backups, digests M1/M4 par espace).
