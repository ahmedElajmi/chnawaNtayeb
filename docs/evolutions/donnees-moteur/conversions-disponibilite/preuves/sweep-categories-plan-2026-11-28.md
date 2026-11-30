# Plan — contrôle des collisions d'identifiants de catégories (sweep, chantier D/F2, 28/11/2026)

**Objet** : pré-lecture du contrôle demandé par le chef (GO 28/11, § 3) — périmètre, contrôles,
preuves attendues. **Aucune exécution avant validation du plan.** Rappel de la correction m7
(du chef) : unicité **globale** des ids de catégorie entre les deux arbres (recettes et
ingrédients) — symétrie « Option 2 » des régions ; `validateCategory` refuse désormais un id
déjà pris dans l'autre arbre (`id-taken`, traduit dans les 4 langues).

## 1. Périmètre

| Élément | Valeur |
|---|---|
| Données | collections de catégories **en base** : arbres recettes + ingrédients (deux arbres distincts, ids comparés globalement) |
| Conditions d'exécution | émulateur Firestore local `127.0.0.1:8080` exclusivement (même discipline que la campagne M4 : projet épinglé vérifié, refus des credentials distants, arrêt à la première anomalie) ; inventaire initial lecture seule et backup vérifié (round-trip) avant toute écriture |
| Espaces | espace de référence du chef (arbitrage à venir — proposé : l'espace de démonstration habituel, à confirmer) |
| Écritures | **le sweep ne modifie rien si aucune collision** ; en cas de collision, **aucune écriture** — simple rapport de divergence |

## 2. Contrôles

1. **Inventaire lecture seule** : compter et lister les catégories des deux arbres (id, nom fr,
   parent, ordre) — aucune écriture.
2. **Backup + round-trip de restauration** en mémoire (fidélité vérifiée) avant toute écriture
   éventuelle — comme la campagne M4.
3. **Détection de collisions** : intersecter les ids des deux arbres. Toute intersection = 
   **divergence signalée** :
   - aucune traduction écrasée (les lignes de traduction des deux arbres restent intactes) ;
   - aucune association arbitraire (aucun rattachement forcé d'une catégorie à l'autre arbre) ;
   - les données concernées isolées dans le rapport pour arbitrage (id, arbres, traductions,
     références d'ingrédients pointant dessus).
4. **Contrôle complémentaire (i18n)** : vérifier que chaque catégorie porte ses traductions
   attendues (id `TRA_<categoryId>-<lang>`), sans modifier rien — lecture seule.
5. **Écriture éventuelle** : si et seulement si aucune collision, le sweep i18n (m11 : ordre
   sweep avant M4 pour les unités déjà verrouillé) peut être proposé comme suite — décision
   distincte du chef. En cas de collision : **arrêt**, preuves gardées, diagnostic présenté.

## 3. Preuves attendues

- Artefacts JSON horodatés dans `.vitest/audit-sweep-categories-<date>/` (jamais commités) :
  inventaire initial, backup, résultat d'intersection (vide ou liste des collisions avec
  contexte complet), contrôle de non-modification (byte-stabilité si aucune écriture).
- Rapport daté dans `preuves/` : constats réels, statuts 5 dimensions, divergences éventuelles
  isolées (jamais corrigées silencieusement), proposition d'arbitrage par collision (aucune
  correction d'id automatique).
- Si une collision existe : le rapport liste **les deux catégories en conflit**, leurs
  traductions, leurs références (ingrédients liés), et les options (renommer l'id d'un côté,
  fusion manuelle) — **sans rien choisir arbitrairement**.

## 4. Séquence proposée (à valider)

[1] préflight gardes + inventaire lecture seule → [2] backup + round-trip vérifié →
[3] intersection des ids des deux arbres → [4a] aucune collision : rapport « conforme, rien à
écrire » / [4b] collision(s) : arrêt, isolation des données, diagnostic → [5] rapport daté.

**En attente du GO d'exécution du chef** (et de son choix d'espace), sur le même modèle que la
campagne M4 : rien n'est exécuté avant.
