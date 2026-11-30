# Préflight vague 1 — espace dédié `demo-chnawa-f2-wave1` (2026-11-29, lecture seule)

**Objet** : préflight complet de la création et de l'initialisation de l'espace dédié
`demo-chnawa-f2-wave1` (décision du chef du 29/11), après le commit `f9c6a96`
(résolution cible d'abord, ids techniques `UNT_…`). **Aucune écriture** : l'espace n'est
pas créé, aucun espace existant n'est modifié (empreintes avant/après byte-stables).
Script : `.vitest/audit-vague1-2026-11-28/vague1-wave1-preflight.ts` ; artefact :
`wave1-preflight-OK.json`.

## 1. Isolation (vérifiée, lecture seule)

| Espace | Collections (volume) | Empreinte après |
| --- | --- | --- |
| `demo-chnawa-f1` | 10 (état 27/11 exact) | byte-stable ✓ |
| `demo-chnawa-f2-m4-legacy` | 5 (units 70, dims 4, translations 35, migration_unit_ids 72, _sync_meta 4) | byte-stable ✓ |
| `demo-chnawa-f2-categories-sweep` | 5 (56, 10, 4, 5, 4) | byte-stable ✓ |
| `demo-chnawa-f2-conversions-rehearsal` (jetable, ids UNT appliqués) | 7 (units 70, ingredients 112, ingredient_units 55…) | byte-stable ✓ |

`demo-chnawa-f2-wave1` : **0 collection** — aucune initialisation n'a commencé. L'émulateur
est local (`127.0.0.1:8080`, garde de script) ; chaque espace est un `projectId` isolé.
Les empreintes complètes (tous documents, byte-level) sont recalculées en fin de course :
**4/4 espaces inchangés**.

## 2. Constat clé — les ids `UNT_…` sont des artefacts par espace

Le même code porte des ids `UNT_…` différents entre `demo-chnawa-f2-m4-legacy`
(`BOX_400_ML` = `UNT_01446401749547163694`) et l'espace répétition (`UNT_60500404745016408474`).
Les **codes fonctionnels** sont la seule identité stable inter-espaces — d'où le format
des données de vague (clées par codes). Conséquence d'initialisation : **pas de copie
verbatim** depuis m4-legacy (forme héritée mixte : 35 docs cible + 35 tombstones héritées,
dims héritées), mais **rejeu de la procédure prouvée** dans wave1 :
`seedUnitRegistry` (M1 : 35 unités héritées) + `migrateUnits` (M4 : forme cible `UNT_…`),
exactement comme l'espace répétition a été amorcé (compteurs validés 35/35).

**Vérification sémantique inter-espaces** (modulo ids par espace) : 35 codes identiques,
dimensions identiques, 35 noms traduits identiques — seul écart attendu : les 2 facteurs
cuillères D3 (données de vague, déjà portés par l'espace répétition).

## 3. Périmètre d'écriture exact (résolu contre le registre cible)

| Opération | Volume | Détail |
| --- | --- | --- |
| `ingredients` — creates (bootstrap seed core) | **112** | parse validé (`parseStoredIngredient`) |
| `ingredients` — updates (références) | **112** | 62 D1 + 46 D2/D3 (g) + 3 D2 (ml) + 1 D4 (huile = l) — put entier, re-lecture validée |
| `ingredients` — alias D5 | **1** | baguette → `UNT_…PIECE` |
| `ingredient_units` — creates | **55** | ids déterministes `iu_<ing>_<UNT_…>` ; exact 4 / estimated 51 (arbitrage 4/51 ✓) ; `validateIngredientUnit` |
| `units` — updates (D3, données de registre) | **2** | TABLESPOON → 15, TEASPOON → 5 |
| Suppressions | **0** | la vague ne supprime jamais |
| Registre (rejeu M1+M4) | 35 unités cible + 35 tombstones héritées + 2 dims + 35 traductions + 72 migration_unit_ids | compteurs validés |

Contrôles du plan : **0 doublon** d'id de ligne ; chaque `unit_id` ∈ registre actif ;
**0 fuite seed** (aucun id planifié n'est un id du seed) ; **D1 62/62** (les formes
d'achat de l'audit 118 sont des slugs hérités — résolution par la correspondance validée,
même chemin que la migration M4) ; clés étrangères : chaque ligne vise un ingrédient du plan.

## 4. Sauvegarde et restauration (procédure, exécutée sous autorisation d'écriture)

- **B1** : backup complet de m4-legacy sur disque **avant** l'initialisation (185 docs attendus).
- **B2** : backup complet de wave1 juste après le rejeu M1+M4 (270 docs attendus).
- **B3** : backup complet de wave1 avant les écritures de vague, puis après — le diff
  avant/après doit être exactement les 169 écritures + 2 facteurs.
- **R1** : restauration = rejeu du JSON de backup dans l'espace (puts entiers, ids
  déterministes), **vérifiée par comparaison d'empreinte complète** avec le backup.
- **R2** : la restauration est répétée sur un espace de contrôle (jamais sur wave1)
  avant d'être considérée fiable.

## 5. Idempotence et interruption

Puts **entiers** par document (jamais de fusion ni de ligne partielle) : une interruption
ne laisse que des documents complets et parse-valides. Ids déterministes
(`iu_<ing>_<UNT_…>`, références par id d'ingrédient) : tout ordre converge ; un rejeu
relit chaque id préexistant comme « contenu identique » (prouvé sur l'espace répétition :
55 relectures identiques, 0 conflit) et complète le reste — jamais de duplication.

## 6. Verdict

**NO-GO conditionnel — 1 anomalie à arbitrer, tout le reste est vert.**

- **Trouvé** : `ing_pesto` porte une ligne d'équivalence (TABLESPOON = 16, estimated,
  note « pâte ≈ 1,05 g/ml — acceptée ») mais est classé **ambigu** dans l'audit 118
  (jamais arbitré) et **n'a aucune référence** — ligne sans ancre, inerte. Deux issues :
  (a) retirer la ligne (suspendue, comme harissa/menthe) ; (b) arbitrage D2 explicite
  (référence g) pour l'ancrer. **Décision du chef requise — aucune valeur inventée.**
- Tout le reste (isolation, registre, volumes, cohérences, idempotence, sauvegardes) : GO.

## 7. Arbitrage pesto (chef, 29/11 — option b) et verdict actualisé

**Arbitrage** : référence `g` pour `ing_pesto` ; équivalence `TABLESPOON = 16 g`,
`estimated`, note conservée (« pâte ≈ 1,05 g/ml — acceptée »). Complément d'ancrage de
l'équivalence D3 déjà validée — aucune nouvelle valeur métier.

**Application au plan** (données `vague1-data.json` mises à jour : `ing_pesto` rejoint le
groupe D2/D3 g) :

| Opération | Avant | Après |
| --- | --- | --- |
| `ingredients` — creates (bootstrap) | 112 | **113** |
| `ingredients` — updates (références) | 112 (62 D1 + 50 D2/D3/D4) | **113 (62 D1 + 51 D2/D3/D4)** |
| `ingredient_units` — creates | 55 | 55 (inchangé — la ligne pesto est désormais ancrée) |
| `units` — updates D3 | 2 | 2 |

**Ancrage vérifié en mémoire (aucune écriture)** — script à lecture seule du registre
(m4-legacy, stand-in sémantique), exécuté puis supprimé :
1. le document pesto (seed core + référence `g`) parse (`parseStoredIngredient`) ;
2. la ligne `iu_ing_pesto_<UNT_…TABLESPOON>` passe `validateIngredientUnit` ;
3. le moteur reconnaît l'ancrage (mêmes chemins que l'exécution) :
   2 c.à.s vs 100 g → **estimated/estimated-sufficient** · vs 30 g →
   **indeterminate/estimated-insufficient** (verdict conçu : une estimation ne démontre
   jamais une insuffisance — règle non-bornes) · vs 32 g → **estimated/estimated-sufficient**.

**Rejeu complet du préflight (lecture seule)** : D1 62/62 · 0 doublon · 0 fuite seed ·
clés étrangères résolues · exact 4 / estimated 51 · empreintes des 4 espaces byte-stables ·
`demo-chnawa-f2-wave1` toujours à 0 collection.

**VERDICT ACTUALISÉ : GO** — plus aucune anomalie bloquante. Le périmètre d'écriture final
(section 3 + arbitrage pesto) est prêt ; l'initialisation de wave1 (rejeu M1+M4) et
l'application des données restent subordonnées à l'autorisation d'écriture distincte du chef.

## 8. Réconciliation finale du périmètre (vérification read-only du 29/11, aucune écriture)

**1 · L'alias D5 baguette n'est PAS une opération supplémentaire.** `ing_pain_baguette`
appartient déjà au groupe D2/D3 `g` (référence `g`) : il figure parmi les **113 documents
`ingredients`**. L'alias (`written_unit_aliases.baguette`) est un **champ supplémentaire du
même document**, écrit dans le **même put entier** — 1 document = 1 écriture.

**2 · Documents distincts par collection.** L'application n'utilise **pas** le DataStore
pour les écritures de vague (comme `vague1-unt-rehearsal.ts` l'a prouvé : puts admin SDK
validés, `_sync_meta` inchangé) — l'initialisation, elle, passe par les migrations elles-mêmes
(`store.put`, leurs compteurs `_sync_meta` font partie de l'initialisation) :

| Phase | Collection | Documents distincts créés | Mis à jour |
| --- | --- | --- | --- |
| Init registre (M1+M4 rejeu) | `units` | 70 (35 cible `UNT_…` + 35 tombstones héritées) | — |
| Init registre | `unit_dimensions` | 4 (2 cible + 2 tombstones) | — |
| Init registre | `unit_translations` | 35 | — |
| Init registre | `migration_unit_ids` | 72 | — |
| Init registre | `_sync_meta` | 4 (compteurs des migrations) | — |
| **Init registre — total** | | **185** (état attendu B2, identique à m4-legacy) | |
| Vague | `ingredients` | — | **113** (seed + référence + alias baguette, 1 put entier par doc) |
| Vague | `ingredient_units` | **55** | — |
| Vague | `units` | — | **2** (TABLESPOON 15, TEASPOON 5) |
| Vague | `_sync_meta` | 0 | 0 (puts admin SDK, aucune contre-écriture de compteur) |
| **Vague — total** | | **55** | **115** |

**3 · Différentiel B3 (snapshot après init vs snapshot après vague).** Calcul : nouveaux
documents (113 `ingredients` + 55 `ingredient_units`) + documents modifiés (2 `units`) +
documents supprimés (0) + `_sync_meta` (0 changement) = **170 documents**. L'ancien
« 169 écritures + 2 facteurs » correspondait au décompte pré-arbitrage pesto (112 + 55 + 2)
et mélangeait opérations et documents : le décompte exact post-pesto est **170 documents
touchés** (168 créés, 2 mis à jour), **0 suppression**. Si le script d'application écrivait
la référence et l'alias en deux puts distincts sur le même document (variante répétition),
le différentiel B3 resterait **170 documents** — seul le nombre d'opérations brutes
changerait (171), sans effet sur l'état final.

**4 · Couverture des sauvegardes.**
- **B1** (m4-legacy avant init, 185 docs) : protège la source de rejeu — l'init ne doit
  strictement rien y écrire (contrôlé par empreinte).
- **B2** (wave1 après init, 185 docs attendus) : restaure l'état « registre initialisé,
  vague non appliquée ».
- **B3-avant** (= B2 vérifié identique) et **B3-après** (état final attendu 353 docs :
  185 + 113 + 55 (les 2 `units` sont des mises à jour déjà comptées dans les 185)) : le diff B3-avant/B3-après doit être
  **exactement les 170 documents du tableau**, rien d'autre.
- **Restauration** : rejeu du JSON de n'importe quel backup (puts entiers, ids
  déterministes) + **vérification par empreinte complète** contre ce backup — chaque
  backup couvre toutes les écritures de son état ; B2 ∪ B3-après couvrent la totalité
  des écritures du périmètre. La restauration est répétée sur un espace de contrôle
  avant d'être invoquée (jamais sur wave1).

**Verdict inchangé : GO** — périmètre réconcilié, aucune anomalie, aucune écriture effectuée,
`demo-chnawa-f2-wave1` toujours à 0 collection.
