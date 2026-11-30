# Campagne M4 post-corrections — plan de pré-contrôles (chantier D, 2026-11-28)

> **Objet** : plan de la campagne M4 de validation des corrections C2 (chaîne `base_unit_id`),
> M1 (garde anti-résurrection) et C1 (bascule serveur stricte), sur l'émulateur de test.
> **Statut** : plan **présenté, non exécuté** — exécution après GO du chef (§ 3 du message du chef).
> **Code en vigueur** : `f1a026e` (lot D technique) sur la branche `docs/f2-coherence-audit`.

## 1. Espaces proposés (à confirmer par le chef)

| Espace | Rôle | État connu |
|---|---|---|
| `demo-chnawa-f1` | **Espace A — re-vérification** : déjà migré M4 (campagne 27/11, registre vide → création depuis la correspondance) | 35 unités cibles + 2 dimensions + 35 lignes `unit_translations` + 37 lignes `migration_unit_ids` |
| Espace neuf **à créer** (proposition : `demo-chnawa-f2-m4-legacy`) | **Espace B — voie réelle C2/M1** : amorcé par M1 (documents d'époque, 35 unités `label/kind`), puis M4 — le seul chemin qui exerce les corrections C2 et M1 sur un registre d'époque | vide (aucune donnée) |

Aucune donnée réelle du chef n'est concernée ; garde permanente
`FIRESTORE_EMULATOR_HOST=localhost:8080` + projet épinglé + **refus hors émulateur** dans le script.

## 2. État initial (lecture seule, avant toute écriture)

Script d'inventaire exécuté AVANT le backup : pour chaque collection concernée — `units`,
`unit_dimensions`, `unit_aliases`, `unit_translations`, `ingredient_units`, `migration_unit_ids`,
`languages`, `ingredients` (références d'achat uniquement) — comptage, formes détectées
(époque : `label`/`kind` ; cible : `code`/`is_active` ; mixte signalé), et pour les ingrédients le
nombre de références `default_purchase_unit_id` par forme. Le rapport d'état initial est archivé
(`.vitest/audit-m4-c2-2026-11-28/state-before.json`).

## 3. Backup et vérification

- Dump intégral des collections du registre **et** des collections protégées (recettes,
  ingrédients, catégories, `countries`, collections de traduction, artefacts de migration) ;
- Restauration testée dans un store mémoire isolé : round-trip fidèle (comparaison octet par
  octet hors révisions techniques), avant toute écriture ;
- Le dump est le point de retour arrière de la campagne (même discipline que les campagnes régions).

## 4. Préconditions (vérifiées avant exécution)

1. Émulateur actif sur `localhost:8080`, projet épinglé, garde de refus hors émulateur ;
2. Code `f1a026e` (C1/C2/M1 commités) — la campagne exécute le code corrigé, pas une version antérieure ;
3. Aucun éditeur ni serveur de développement connecté à l'espace pendant la fenêtre de migration ;
4. Espace B vierge (aucune donnée) ; espace A : aucune écriture depuis la campagne du 27/11 ;
5. `c.à.s / L` reste non résolu (présence seule — aucune unité inventée) ; aucun facteur de cuillère.

## 5. Périmètre exact

| Collection | Lecture | Écriture |
|---|---|---|
| `units`, `unit_dimensions` | oui | documents cibles + marque `deleted` des documents d'époque (M4, étapes 1–2, 3, 7, 8 bis) |
| `unit_translations` | oui | lignes de noms (M4 `writeTranslations`) |
| `migration_unit_ids` | oui | correspondance durable (idempotence) |
| `ingredients` | oui | réécriture des références d'achat par la correspondance (M4 étape 6 — Espace B uniquement si des références existent) |
| `unit_aliases` | oui (0 attendu) | aucune |
| 11 collections protégées | oui (comparaison byte-stable) | **aucune** |

## 6. Contrôles d'intégrité et de non-régression (les deux espaces)

1. **35 unités cibles + 2 dimensions** (`MASS`/`VOLUME`) après exécution 1 ; `validateTargetRegistry` = 0 problème ;
2. **Liens `base_unit_id`** (C2) : chaque dimension porte la base vérifiée — GRAM pour MASS,
   MILLILITER pour VOLUME, `base_factor` exactement 1 ;
3. **Références `dimension_id`** : chaque unité dimensionnée pointe une dimension existante ; les
   unités comptées n'en portent aucune (jamais de COUNT) ;
4. **Traductions** : une ligne `fr` par unité (nom validé de la table de revue), aucune divergence
   signalée, aucune ligne sans texte ;
5. **Documents d'époque** : marqués `deleted` après vérification (unités ET dimensions — m6),
   contenu conservé verbatim dans le tombstone (rollback possible) ;
6. **Résurrection (M1)** : M1 re-joué **3 fois** après M4 → 0 écriture, marqueurs intacts,
   état octet-stable (garde anti-résurrection, chef GO 28/11) ;
7. **Non-régression** : la recette `r1` (données Q2 de l'Espace A) identique avant/après ; les 11
   collections protégées byte-stables ;
8. **Idempotence** : exécution 2 de M4 → 0 création, 0 correspondance, 0 traduction, état
   octet-par-octet identique à l'après-exécution 1 ;
9. **Bascule serveur (C1)** : sur l'Espace B migré, une écriture endpoint de document cible est
   acceptée (lecture de contrôle par `collectionSpec('units').parse`) — vérification en fin de
   campagne, aucune donnée laissée par ce contrôle (document de contrôle supprimé ensuite).

## 7. Stratégie de reprise

- La correspondance `old_id → new_id` est **persistée avant toute écriture cible** et réutilisée à
  chaque re-run : une unité déjà migrée ne reçoit jamais un nouvel id ;
- Une interruption entre deux documents laisse des espaces partiellement migrés : la ré-exécution
  converge (chaque étape vérifie avant d'écrire) ;
- Le marqueur de complétion n'existe pas encore pour M4 — la reprise est **convergence par
  ré-exécution**, démontrée par le run 2 (0 écriture) ;
- Retour arrière = restauration du backup pré-campagne (round-trip testé au § 3), documentée pas
  à pas dans le rapport.

## 8. Exécution et preuves

- Deux exécutions (run 1 = migration, run 2 = idempotence) + 3 re-jouages M1 ;
- Artefacts dans `.vitest/audit-m4-c2-2026-11-28/` : `state-before.json`, dumps, `m4-run1.json`,
  `m4-run2.json`, journaux M1 ; rapport daté archivé dans `preuves/` (jamais d'écrasement des
  preuves antérieures) ;
- Aucun push, aucune PR : les preuves restent locales jusqu'au GO du chef.
