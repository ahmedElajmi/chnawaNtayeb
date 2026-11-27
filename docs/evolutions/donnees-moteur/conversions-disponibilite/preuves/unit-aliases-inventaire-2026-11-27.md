# Lot unit_aliases — inventaire et stratégie de reprise (2026-11-27)

**Objet** : inventaire des **21 lignes `unit_aliases`** de l'espace **isolé**
(`demo-chnawa-i18n-sweep`), sauvegarde archivée, recherche exhaustive de leurs
consommateurs, stratégie de reprise proposée. **Aucune suppression ni transformation
n'a été effectuée** (autorisation du chef 27/11 — § 5).

## 1. Inventaire (sauvegarde archivée : `.vitest/audit-unit-aliases-2026-11-27/unit_aliases-before.json`)

| Élément | Résultat |
|---|---|
| Lignes | **21**, forme homogène `{alias, id, revision, unit_id}` (une seule forme, aucune colonne superflue) |
| Marqueurs de suppression | 0 |
| Cibles distinctes | 20 (`l` visée deux fois, 19 une fois) |
| Nature | formes écrites d'époque vers des ids de slug (`100 g→100-g`, `250 g→250-g`, `boite`, `c-a-s`, `piece`, `pincee`, `tete`, `barquette-250-g`, `brique-20-cl`…) |
| État du registre du même espace | 35 unités, 2 dimensions, 35 traductions, 0 `ingredient_units`, 0 `migration_unit_ids` |

La sauvegarde est un dump complet **en lecture seule** : les 21 lignes restent en base,
intactes et vérifiables par relecture.

## 2. Consommateurs — recherche exhaustive dans le code (lecture de l'arbre)

- **Aucun lecteur fonctionnel** : la collection a été retirée du contrat client
  (`01a2ed4` — persistence.ts, collections/règles du serveur, conteneur débranché) ;
- l'IndexedDB **supprime** sa boutique obsolète à l'upgrade (`indexedDbCollectionCache.ts`,
  DB_VERSION 8) — aucune copie locale ne l'alimente plus ;
- le serveur **l'accepte et l'ignore** (compatibilité des anciens clients), jamais relue ;
- M4 (`unitRegistryMigration.ts`) **ne touche jamais** ces lignes (garde écrite dans le module) ;
- `RegistryUnitAlias` ne vit plus que comme **jeton runtime dérivé du seed** (tables du
  code) — rien n'est persisté ;
- 2 commentaires obsolètes citant la collection (`src/core/catalog/validation.ts:91`,
  `IngredientEditorModal.tsx:76`) : déjà signalés au chef, hors périmètre.

**Conclusion : les 21 lignes sont fonctionnellement inertes** — aucune voie de lecture
n'existe plus dans le client ni dans le serveur.

## 3. Stratégie de reprise proposée (soumise au chef, aucune action)

1. **Preuve de couverture** : vérifier, forme écrite par forme écrite, que chacune des
   21 alias est **résoluble par le nouveau chemin strict** (id, code, symbole, nom
   localisé i18n du registre migré de l'espace) — y compris les formes composées
   (`100 g`, `barquette-250-g`) et les formes d'accent (`c.à.s`). Toute forme non
   résoluble serait consignée, jamais réinterprétée.
2. **Arbitrage du chef** sur l'issue des 21 lignes, après preuve :
   - **(A) suppression** (à condition de couverture 100 % + sauvegarde déjà archivée +
     rapport de preuve), ou **(B) conservation archivée** (les lignes restent en base,
     inertes, comme document historique) ;
3. Dans les deux cas : le rapport de preuve consigne alias par alias la résolution
   observée (forme écrite → unité cible → voie de résolution), la sauvegarde reste
   l'artefact de reprise, et **une suppression est réversible** (restauration possible
   depuis `unit_aliases-before.json`).
4. Point de contrôle intermédiaire à lever : confirmer si les 35 unités de cet espace
   portent des **ids de slug** (créées par le registre M1 dérivé du code) ou des ids
   `UNT_…` (M4) — cela détermine si les cibles des alias (`c-a-s`, `piece`…) pointent
   encore vers des documents existants.

## 4. Statuts

- Inventaire + sauvegarde : **exécutés** (artefacts archivés) ;
- Recherche de consommateurs : **exécutée** (0 lecteur) ;
- Suppression/transformation : **non effectuée, non autorisée** à ce stade ;
- Éditeur backoffice : incrément distinct ; orphelines régions : hors périmètre ; audit
  consolidé des ingrédients : en attente de la revue du chef ; push/PR/merge/release :
  non autorisés.
