# Wave 1 — application sur `demo-chnawa-f2-wave1` (2026-11-29, GO du chef)

**Objet** : exécution de bout en bout de la vague 1 sur l'espace dédié, périmètre
réconcilié (rapport préflight § 8). Script : `vague1-wave1-apply.ts` (arbre C) ;
artefacts : `wave1-OK.json`, `wave1-B1-source-before.json`, `wave1-B2-after-init.json`,
`wave1-B3-before.json`, `wave1-B3-after.json`.

## 1. Déroulement réel et incidents (transparence)

1. **Arrêt n° 1 — dérive du compteur M1 (signalée, option A validée par le chef)** :
   le premier lancement s'est arrêté après M1 (`unitsCreated=36` ≠ 35 attendu). Cause :
   le seed porte 36 unités depuis l'arbitrage D5 N4 (`jaune`, committé `f36297a`), ajouté
   après le bootstrap des espaces de référence — baseline périmée, pas un défaut de
   données. Décision du chef : option A (conserver le seed actuel et l'état partiel,
   attendus corrigés M1=36, B2=186, final=354).
2. **Arrêt n° 2 et n° 3 — défauts du script de vérification lui-même** (détectés par ses
   propres gardes, aucune donnée métier touchée) : (a) filtre des unités actives laissant
   passer les enregistrements nuls des tombstones (le parseur renvoie `null` pour
   `deleted:true`) ; (b) records de registre lus **avant** l'écriture des facteurs
   cuillères — le lookup du moteur ne voyait pas les 15/5. Corrigés dans le script ; la
   vague étant composée de puts entiers, la reprise reconverge sans état intermédiaire.
3. Reprise finale : registre vérifié (état post-init depuis B2 disque), vague re-appliquée
   à l'identique, différentiel recalculé contre la **snapshot pré-vague sur disque**.

## 2. Initialisation du registre (M1 + M4 rejeu)

- B1 : backup complet de m4-legacy sur disque **avant** l'init — **185 docs** ✓
  (l'espace source est resté byte-stable sur toute la durée, contrôlé en fin de course).
- M1 : **36 unités héritées** créées (dont `jaune`, `kind: count`, sans facteur) + 2
  dimensions héritées. Rejeu idempotent vérifié : `unitsCreated=0, dimensionsCreated=0`.
- M4 : **35 unités converties** en forme cible `UNT_…` propres à l'espace ;
  `jaune` reste unité héritée **active** (pas de ligne de correspondance) — résolu par la
  fusion seed du `composeRuntimeLookup`.
- Registre final : `units=71` (35 cible + 35 tombstones héritées + `jaune`), `dims=4`,
  `unit_translations=35`, `migration_unit_ids=72`, `_sync_meta=4` → **186 docs** ✓.
- B2 : **186 docs** sur disque ; B3-before identique à B2 ✓.

## 3. Application de la vague (périmètre réconcilié)

- `ingredients` : **113 documents**, 1 put entier chacun (contenu seed + référence
  `conversion_reference_unit_id` + alias D5 baguette dans le même put), parse validé
  avant, re-lecture validée après (référence et alias relus).
- `ingredient_units` : **55 créations** — ids déterministes `iu_<ing>_<UNT_…>`,
  `validateIngredientUnit`, re-lecture ; **exact 4 / estimated 51** ✓.
- `units` : **2 mises à jour** — TABLESPOON (`UNT_87242699329560789851`) base_factor = 15,
  TEASPOON (`UNT_37983215590020977048`) base_factor = 5, relues.
- Suppressions : **0**. `_sync_meta` : **inchangé** (aucune contre-écriture de compteur).

## 4. Différentiel B3 et état final

- **Différentiel exact : 170 documents** — 168 créés (113 `ingredients` + 55
  `ingredient_units`) + 2 mis à jour (`units`) + **0 supprimé** + `_sync_meta` inchangé ✓.
- **État final : 354 documents** (`_sync_meta=4, ingredient_units=55, ingredients=113,
  migration_unit_ids=72, unit_dimensions=4, unit_translations=35, units=71`) — attendu 354 ✓.

## 5. Intégrité

- Tout `ingredient_units.unit_id` et toute référence commencent par `UNT_` — **0 fuite seed** ✓.
- 113 références : 47 GRAM, 3 MILLILITER, 63 unités comptées/conditionnements — chaque
  ligne vise un ingrédient du plan, chaque `unit_id` appartient au registre actif ✓.
- Doublons d'ids : 0 (vérifiés à l'écriture). Traductions : 35 lignes, chaque
  `entity_id` résout dans le registre ✓.

## 6. Les 11 verdicts moteur (registre wave1, facteurs inclus)

9 attentes + huile-D4 + harissa = **11/11 verts** :
farine 2 c.à.s vs 1 kg → estimated/estimated-sufficient · œuf 3 pièces vs 150 g →
estimated/estimated-sufficient · baguette « (s rassis) » vs 250 g →
estimated/estimated-sufficient · levure 1 sachet vs 5 g → confirmed/exact-sufficient ·
maïzena 1 boîte vs 400 g → confirmed/exact-sufficient · pâte brisée 1 rouleau vs 230 g →
confirmed/exact-sufficient · pâte feuilletée 1 rouleau vs 230 g →
confirmed/exact-sufficient · huile 3 c.à.s vs 0,5 l → confirmed/exact-sufficient ·
**pesto 2 c.à.s vs 100 g → estimated/estimated-sufficient** (le verdict complémentaire né
de l'arbitrage pesto option b : il vérifie l'ancrage de l'équivalence D3 déjà validée,
sans élargir le périmètre) · huile : les grammes ne sont jamais un chemin (D4) →
indeterminate/conversion-impossible · harissa (suspendue) → aucun contexte.

## 7. Idempotence et isolation

- **170 re-puts identiques** (113 + 55 + 2) → état **byte-identique** ✓.
- Empreintes des 4 espaces existants (f1, m4-legacy, categories-sweep, répétition) :
  **byte-stables** ✓ — aucun espace existant modifié.

## 8. Conclusion

Wave 1 appliquée intégralement selon le périmètre réconcilié et le GO du chef, avec les
deux incidents documentés (dérive de seed signalée puis arbitrée ; défauts du script de
vérification corrigés dans le script). `demo-chnawa-f2-wave1` porte désormais le registre
cible en ids techniques `UNT_…` et les données de conversion complètes. Prochaines étapes
soumises à GO distincts : commit documentaire, T7 (campagne finale), T8 (intégration).
