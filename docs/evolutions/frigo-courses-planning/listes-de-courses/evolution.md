# Listes de courses — refonte de la modélisation (chantier de conception)

> Famille : frigo-courses-planning · Statut : **conception non commencée — piste de conception à
> instruire** ; aucune décision métier prise · Mise à jour : 02/12/2026 ·
> Origine : réflexion du chef consignée à la clôture de S1 (stock unifié)

## 1. Objectifs et périmètre

Instruire la modélisation métier des listes de courses au-delà de la structure en vigueur
(`GroceryList` / `GroceryItem`, `src/core/grocery/types.ts`), sans décider à ce stade. Sujets à
instruire, tels que posés par le chef :

- **Modèle potentiel `ShoppingList` / `ShoppingListItem`** — une refonte de nommage qui
  accompagnerait une refonte du modèle (à distinguer du simple renommage cosmétique).
- **Une ou plusieurs listes** — l'état actuel porte déjà des listes nommées multiples avec une
  liste active (`resolveActiveGroceryListId`, getter de compat `kitchen.groceryList`) ; la
  question est de savoir si le modèle cible conserve exactement cette sémantique.
- **Articles du catalogue et articles libres** — aujourd'hui un item porte un `ingredient_id`
  facultatif (`is_custom` quand absent) ; le modèle cible doit-il distinguer plus franchement les
  deux origines ?
- **Quantités et unités facultatives** — `quantity`/`unit` sont actuellement obligatoires sur
  `GroceryItem` ; l'option d'une saisie sans quantité est à instruire.
- **Regroupement des ingrédients provenant des recettes** — fusion actuelle par
  `addGroceryItems` (unités compatibles = une ligne, incompatibles = deux lignes) ; règle de
  regroupement à requalifier dans le modèle cible.
- **État acheté / non acheté** — `is_checked` aujourd'hui ; cycle cochable simple, sans notion de
  « course terminée » au niveau de la liste.
- **Origine des articles** — traçabilité de la provenance (recette, saisie libre, ajout frigo) :
  pas de champ dédié en vigueur, sujet ouvert.
- **Cycle de vie des listes** — création, duplication (`duplicateGroceryList`, copies non
  cochées à ids frais), archivage/suppression : quel cycle de vie formel pour le modèle cible ?
- **Séparation des données métier et des métadonnées techniques** — la séparation en vigueur
  (`GroceryItem` = métier ; `revision`/`updated_at` portés par la couche de synchronisation,
  jamais dans le document) est la convention générale du projet ; à préserver ou à justifier
  autrement.

## 2. Analyse de l'existant — sections de synchronisation kitchen

Analyse des noms de sections portés par le document de synchronisation (`server/storage`,

- **`groceryLists`** (section courante) : porte les listes nommées multiples et la liste active.
  C'est la section lue et écrite par le client actuel — **légitime, à conserver**.
- **`groceryList`** (section legacy, singulier) : ancienne liste unique, **acceptée pour une
  version de transition** par `readSection` (`server/routes/kitchenRoutes.ts`), ignorée par le
  client actuel. Sort à arbitrer pendant ce chantier (retrait après fenêtre de transition).
- **`groceryMeta`** (section legacy, métadonnées de l'ancienne liste unique) : même statut de
  transition que `groceryList` ; le couple `groceryList` + `groceryMeta` n'a plus de lecteur côté
  client. Retrait coordonné à arbitrer avec le point précédent.

> Note de provenance : cette analyse a été écrite à la clôture de S1 (stock unifié), alors que
> `groceryMeta` restait acceptée par le serveur pour la fenêtre de transition.

## 3. Dépendances

- Le chantier suppose le modèle de stock unifié livré (S1) et la fenêtre de transition des
  sections legacy kitchen close ou datée (décision serveur, hors de ce chantier).
- E4 « Frigo & courses — UI » consomme le modèle résultant : toute décision de ce chantier est
  un prérequis de la stabilisation de l'écran courses.

## 4. État d'avancement

Conception non commencée — ce document consigne la piste et ses questions ouvertes ; aucune
décision métier n'est prise, aucune implémentation n'est engagée.
