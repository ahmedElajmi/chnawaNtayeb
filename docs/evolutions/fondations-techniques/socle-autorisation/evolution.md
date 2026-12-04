# Socle Autorisation — conception U3 (état courant)

> Ids : U3 · Famille : fondations-techniques · Statut : **conception validée et clôturée —
> NON implémenté ; aucun GO d'implémentation n'a été donné** · Règle de lecture : ce document
> est **autonome** — il contient l'intégralité de la conception du domaine Authorization
> (arbitrages A3-5 à A3-19 + B1 validés par le chef) ; les implémentations U1 (User) et
> U2 (Authentication) sont déjà réalisées et clôturées.

## 1. Objectif et périmètre

Conception du domaine Authorization : permissions, rôles, affectations, groupes, rôle
système Super Admin, protection du dernier administrateur actif. Le domaine est distinct
de l'Authentication (U2) et du cycle de vie des comptes (U4).

**Dans le périmètre de conception** : modèle de données ; registre de permissions en code ;
rôle système protégé ; verrou logique transactionnel ; service transactionnel central ;
ports (lecture / mutable / privilégié) ; bootstrap privilégié de récupération ;
`unlockAccount` (côté Authentication, autorisation fail-closed) ; suite de conformité
paramétrée ; adaptateurs mémoire et MySQL.

**Hors périmètre (chantiers distincts, GO requis)** : endpoints HTTP et wiring (U5) ;
migration des administrateurs Firestore legacy ; lifecycle des comptes (U4) ; procédure
exceptionnelle de révocation du rôle système ; adaptateur PostgreSQL et ses tests ; reset
de données ; toute opération Git.

## 2. Modèle

Entités persistées : `roles`, `role_permissions`, `user_roles`, `groups`, `group_roles`,
`user_groups` — plus la table technique `authorization_guard` (§ 7). Identifiants générés
par le mécanisme central du projet, préfixes **`ROL_`** et **`GRP_`** (registre
`ENTITY_ID_PREFIXES` enrichi). Références utilisateurs par `users.user_id` seul —
**aucune** donnée d'identité (email…) dans les tables d'autorisation ; **aucune** colonne
ajoutée à `users`.

- Les groupes **ne contiennent pas d'autres groupes** (structurel : `group_roles` ne
  référence que des rôles).
- Unicité des noms (`roles_name_uk`, `groups_name_uk`) ; statuts `'active' | 'disabled'`
  (CHECK) ; désactivation **réversible** sans suppression des affectations ; les éléments
  inactifs ne contribuent à **aucun** droit effectif.
- Suppressions gardées : `role-in-use` (rôle affecté à un utilisateur **ou** à un groupe),
  `group-in-use` (groupe peuplé) — erreurs fonctionnelles stables.
- Affectations idempotentes (re-granter est un no-op réussi).

## 3. Registre des permissions (A3-7)

- Catalogue **exclusivement dans le code**, identifiants stables `domain.action` ;
  registre initial : `authorization.manage` (la permission admini), `authentication.accounts.unlock`.
- **Aucune table de catalogue** : la base ne persiste que les affectations rôle-permission.
- L'ajout d'une permission = évolution applicative, sans migration du référentiel.
- Une permission **inconnue du registre est toujours refusée**, même si une affectation
  existe en base — et même pour le Super Admin. Les lignes `role_permissions` référençant
  une permission retirée du registre sont **ignorées, jamais accordées implicitement**.
- Aucune permission inconnue ne peut être attribuée ni persistée (validation au service ;
  CHECK de forme en défense en profondeur, par moteur).

## 4. Rôle système Super Admin (A3-9, B1, A3-19)

- Marqueur métier : **`roles.is_system = 1`** — jamais le nom, le libellé ou
  l'identifiant. Nom cosmétique fixé à la création (défaut `super-admin`,
  configurable via `BOOTSTRAP_ADMIN_ROLE_NAME` — journal §19, écart E1), **jamais lu** par le code.
- Il confère **dynamiquement** toutes les permissions **connues** du registre (y compris
  les futures) — **zéro** ligne `RolePermission` requise. Un utilisateur inactif ne
  possède **aucun** privilège, même doté du rôle système.
- **Immutabilité (B1)** : toute la ligne `roles` est immuable via les opérations
  ordinaires — suppression, modification d'une propriété quelconque (nom inclus),
  désactivation, promotion d'un rôle ordinaire — refusées avec l'erreur stable
  `system-role`.
- **Non-attribuable ordinairement** : `grantRole(systemRole)` et
  `addRoleToGroup(systemRole)` refusés (`system-role`) ; **aucun groupe ne porte le rôle
  système**. **A3-19** : sa **révocation** n'est pas non plus une opération ordinaire —
  elle relève d'une procédure exceptionnelle dédiée (§ 5, chantier distinct).
- L'unicité fonctionnelle (A3-6 reformulé) : **service transactionnel + verrou logique**
  (§ 7) ; au plus un rôle système ; **zéro** licite avant le bootstrap opt-in. Les
  défenses SQL (index fonctionnel « au plus un », triggers) sont des renforcements
  **optionnels par moteur**, jamais l'unique mécanisme.

## 5. Les quatre notions distinctes (invariants de référence)

| Notion | Objet | Statut U3 |
|---|---|---|
| **Immutabilité du rôle système** | la ligne `roles` (`is_system=1`) | immuable via tout mécanisme ordinaire ; renforcée par les défenses SQL optionnelles du moteur ; **aucune** procédure ne la modifiera |
| **Affectation du rôle système** | ligne `user_roles` (compte ↔ rôle système) | créée **uniquement** par le bootstrap opt-in ; aucun retrait ordinaire (`system-role`) |
| **Révocation exceptionnelle** | retrait d'une **affectation** par procédure dédiée | **non conçue, non implémentée** ; devra respecter l'invariant dernier-admin et faire l'objet d'un GO distinct ; ne touchera jamais la ligne `roles` |
| **Bootstrap de récupération** | création d'un **nouveau** compte Super Admin | disponible (§ 6), autorisé uniquement si **zéro détenteur actif** du rôle système |

Conséquence documentée : en U3, **aucun chemin de démotion** d'un Super Admin n'existe ;
un compte désactivé/supprimé (U4) cesse d'être détenteur effectif par son **statut** (la
ligne d'affectation demeure, ignorée pour un utilisateur inactif).

## 6. Bootstrap privilégié de récupération (A3-8, A3-13, A3-18)

Le bootstrap Super Admin est une **opération privilégiée de récupération**, jamais une
procédure ordinaire d'attribution ou de révocation :

- exécution **exclusivement via la CLI dédiée** (`db:bootstrap-admin`), connectée au
  compte DB bootstrap dédié (identité et privilèges contrôlés — DML minimal, sans
  TRIGGER/DDL/DELETE ; secrets `.env`, jamais au runtime ; auto-vérification
  `SELECT USER()` fail-closed avant toute écriture) ;
- **atomicité complète** : compte + credentials + rôle(s) + affectation(s) en une seule
  transaction, 100 % DML (aucune instruction à commit implicite) — tout échec annule
  l'ensemble ;
- **refus `super-admin-exists`** si un détenteur **actif** du rôle système existe — refus
  **global** de la transaction (aucun compte créé), identique en séquentiel et en
  concurrence ;
- **création d'un nouveau compte uniquement** ; **aucune promotion** d'un compte existant
  (aucun chemin en U3 pour attacher le rôle système à un compte déjà présent) ;
- find-or-create du rôle système **par la propriété `is_system`, jamais par le nom** ;
  collisions résolues **propriété avant nom** (jamais de réutilisation d'un rôle
  ordinaire) ; re-lecture par propriété d'abord en cas de duplicate-key, la contrainte
  signalée par le driver n'étant consultée qu'en diagnostic ;
- **traçabilité** de l'opération journalisée par le CLI (compte créé, rôle attaché,
  instant) ; aucune possibilité de contourner les invariants (uniqueness natives +
  garde `super-admin-exists` transactionnelle) ;
- variables **définitives** : `BOOTSTRAP_ADMIN_SUPER` (l'opt-in super admin),
  `BOOTSTRAP_ADMIN_ROLE_NAME` (+ variables de compte U2 inchangées ; alignées sur le
  CLI et `.env.example` — journal §19, écart E1) ; **A3-18** :
  `BOOTSTRAP_ADMIN_PERMISSIONS` **n'existe pas** — le rôle ordinaire éventuellement
  créé/attaché naît **sans permission**, sa configuration relevant ensuite du mécanisme
  normal d'autorisation ;
- sans opt-in, le comportement U2 reste **bit à bit inchangé** (test de non-régression).

## 7. Verrou logique partagé — `authorization_guard` (A3-14, A3-15)

- Table technique runner-owned, créée et initialisée **idempotemment** par la migration
  (`ON DUPLICATE KEY` chez MySQL ; syntaxe traduite par chaque moteur — exception
  documentée à la règle « aucune seed », au titre d'infrastructure).
- **Toutes** les mutations Authorization (A3-15(i) : ajoutantes incluses) passent par le
  service transactionnel central : `transaction → ancre FOR UPDATE (PREMIER énoncé) →
  vérification de l'acteur → invariants → mutations → commit/rollback`.
- L'ordre « ancre en premier » est un **invariant de séquence** : sous `REPEATABLE READ`,
  le snapshot est établi à la première lecture ; l'ancrage attendu puis acquis garantit
  que le snapshot inclut l'état post-commit de toute exécution précédente — les contrôles
  (unicité, comptage, acteur) sont exacts, pas seulement conservateurs.
- **Fail-closed** : ancre absente, verrou non obtenu ou `lock-wait timeout` → rollback,
  erreur maîtrisée `storage-unavailable`, **aucune écriture métier** ; la garde est
  vérifiée à chaque opération.
- `GET_LOCK` n'est **pas** utilisé pour cette section critique (limites de couverture du
  couple verrou/transaction) ; il reste limité au runner de migrations (usage existant).

## 8. Protection du dernier administrateur actif (A3-11)

- Invariant : il existe toujours **au moins un** utilisateur **actif** disposant
  **effectivement** de `authorization.manage` — par rôle direct, par rôle de groupe, ou
  par le rôle système. Le comptage est effectué par le **même** code que `can()`
  (`adminHolderIds`) ; test de parité SQL ↔ core sur fixtures identiques.
- Toute mutation pouvant réduire les porteurs est **refusée** si zéro détenteur actif
  résulterait (`last-admin`, rollback réel) : révocation de permission, désactivation/
  suppression de rôle, révocation d'affectation directe, retrait d'un rôle de groupe,
  désactivation/suppression de groupe, retrait d'un utilisateur de groupe — et **toute
  future mutation réductrice** (obligation écrite dans le port ; les changements de
  statut de U4 devront l'emprunter).
- La règle est portée par le **backend** et exécutée **transactionnellement** sous le
  verrou logique ; elle ne prétend pas couvrir les écritures SQL externes privilégiées
  (limite documentée, § 11).

## 9. Centralisation des mutations et surfaces de ports (A3-15)

- Trois surfaces : `AuthorizationReadPort` (lecture, **structurellement** sans méthode de
  mutation), `mutationPorts` (**non réexporté** par l'index public), `SystemRoleStore`
  (privilégié, consommé uniquement par la composition bootstrap).
- Chaque mutation : acteur explicite `actorUserId` + vérification
  `can(actor, 'authorization.manage')` **au niveau service**, à l'intérieur de la section
  critique ; échec `forbidden`.
- Aucun chemin alternatif : test de surface (absence des symboles mutables/privilégiés de
  l'entrée publique) + tests d'absence de mutation hors service.

## 10. Lectures Authorization

- `loadUserAuthorization(userId)` : lecture **cohérente de 7 tables** (users, user_roles,
  roles, role_permissions, user_groups, groups, group_roles) sous **une seule
  transaction** (snapshot `REPEATABLE READ` unique) — jamais de lecture déchirée.
- `can()` / `effectivePermissionsFor()` : recalcul **à chaque contrôle, sans cache** ;
  la révocation est effective pour les décisions dont le snapshot commence **après** le
  commit ; une transaction de lecture déjà engagée conserve son snapshot jusqu'à sa fin
  (comportement standard documenté). `SET TRANSACTION READ ONLY` non retenu (fragile
  avec le cycle knex/mysql2 ; la lecture seule est garantie par le port).
- Les sessions (U2) sont revalidées contre la base à chaque requête ; le cache des
  réglages de sécurité (U2) ne participe à aucune décision d'autorisation.

## 11. Timeout, contention et limites (A3-16)

- Attente de verrou bornée **30 s**, configurée **uniformément à la création des
  connexions du pool runtime** (`pool.afterCreate`) — zéro pollution entre requêtes
  possible ; la configuration s'applique à tout le pool (peut affecter U1/Stock, documenté).
- Distinction documentée : timeout d'acquisition de verrou / timeout de requête /
  durée de transaction / **budget global de retries** (borné via le mécanisme de
  contention existant : retries finis × 30 s) ; **aucune promesse de timeout global de
  transaction** — une transaction « coincée » maintient l'ancrage et dégrade en
  fail-closed visible (≤ 30 s par tentative), sans corruption.
- Migrations hors pool runtime (défaut serveur conservé).

## 12. Défense en profondeur, limites et compte bootstrap (A3-5, A3-10)

- **Couches** : core (invariants purs) → services (acteur + gardes) → adaptateurs
  (paramétrage, ordre des opérations) → SQL (CHECK/FK, index, **triggers optionnels par
  moteur**). Les triggers MySQL retenus : immuabilité de la ligne système + **anti-
  promotion 0→1** + INSERT réservé à l'**identité complète `USER()`** du compte bootstrap
  (`CURRENT_USER()` vaut le DEFINER — exclu). Aucun trigger `group_roles` en U3
  (décision de portabilité) : l'interdiction du rôle système dans un groupe est portée
  par le service et ses tests ; un durcissement SQL pourra être réévalué plus tard.
- **Compte DB bootstrap dédié** (A3-10) : privilèges minimaux par moteur et par
  déploiement ; **sans TRIGGER/DDL/DELETE** (vérifié : l'activation d'un trigger n'exige
  pas le privilège TRIGGER de l'invoker, seulement du DEFINER) ; configuration des
  comptes ≠ règle métier du domaine (A3-12 : séparation migrations/runtime/bootstrap
  possible et progressive, non imposée).
- **Limites documentées** : les écritures SQL externes privilégiées contournent toutes
  les garanties applicatives (unicité fonctionnelle, immuabilité, dernier-admin) — un
  DBA peut altérer les défenses SQL ; le détenteur des credentials bootstrap dispose de
  facto du contrôle des attributions (protection process : machine opérateur, secrets
  hors commit) ; pas de row-level security en MySQL ; les triggers n'immunisent ni
  contre un DROP TRIGGER ni contre une écriture directe hors application.

## 13. Compatibilité MySQL / PostgreSQL (A3-17)

- Contrats, invariants et services **moteur-neutres** ; les spécificités
  (triggers, `CHECK REGEXP_LIKE` vs regex, upsert `ON DUPLICATE KEY` vs `ON CONFLICT`,
  `innodb_lock_wait_timeout` vs `lock_timeout`, index fonctionnel vs contrainte
  partielle, errno vs SQLSTATE de contention, privilèges) restent encapsulés dans les
  adaptateurs et migrations de chaque moteur.
- **U3 n'implémente pas PostgreSQL** : adaptateur mémoire (référence du contrat) +
  adaptateur MySQL ; la **suite de conformité paramétrée** (pilotée par une fabrique
  d'adaptateur) garantit que le futur adaptateur PG respectera les mêmes garanties
  fonctionnelles — son implémentation et ses tests réels = GO distinct.

## 14. Dépendances U1 / U2 (vérifiées)

- FK vers `users` (socle enrichi, jamais remplacé) ; transitions de statut via le port U1
  (machine à états du core) ; identifiants via le mécanisme central (`ROL_`/`GRP_`).
- Extensions **additives** d'U2 : `unlockAccount` dans `server/authentication/service.ts`
  avec callback `authorize` **injecté** (fail-closed : absent = refus), vérifié au
  niveau service via `authentication.accounts.unlock` ; champ optionnel `superAdmin` de
  `RegistrationStore` (transaction users + authentication + superAdmin) — comportement
  U2 inchangé sans opt-in. **Aucune dépendance inverse** d'U1/U2 vers U3.

## 15. Tests attendus (implémentation future)

Permissions inconnues refusées ; Super Admin limité au registre ; utilisateur inactif
sans privilèges ; indépendance du nom (contre-preuves) ; protection du rôle système
(`system-role` sur toute opération ordinaire, promotion impossible) ; unicité sous
concurrence ; dernier administrateur (séquentiel + concurrence, rollback réel, blocage
de la section critique, perte de connexion via `KILL` de session propre, parité
SQL↔core) ; mutations uniquement via le service ; bootstrap : atomique, concurrent,
déjà exécuté (`super-admin-exists`), échec à chaque étape intermédiaire sans création
partielle, collisions propriété-avant-nom ; fail-closed de l'ancre ; timeout et
contention bornés ; surface des ports ; lectures snapshot cohérent ; révocation
effective pour les nouveaux snapshots ; non-régression U2. Suite de conformité commune
mémoire/MySQL ; tests spécifiques MySQL (triggers, singleton, KILL).

## 16. Journal des arbitrages validés

A3-5 (triggers UPDATE anti-promotion/immuabilité, DELETE, INSERT par `USER()` —
renforcements moteur optionnels) · A3-6 (au plus un rôle système ; garantie fonctionnelle
= service + verrou) · A3-7 (registre de code) · A3-8 (variables définitives, sans
`BOOTSTRAP_ADMIN_PERMISSIONS`) · A3-9 (marqueur `is_system`, nom cosmétique) ·
A3-10 (compte bootstrap dédié minimal) · A3-11 (dernier admin : backend + transaction) ·
A3-12 (séparation des comptes possible et progressive) · A3-13 (bootstrap Super Admin
unique : attachement si zéro détenteur actif, sinon refus global `super-admin-exists` ;
attribution ultérieure = GO distinct) · A3-14 (`authorization_guard`, fail-closed) ·
A3-15(i) (toutes les mutations sous l'ancrage) · A3-16(a) (timeout uniforme par pool) ·
A3-17 (portabilité : pas de PG en U3) · A3-18 (pas de `BOOTSTRAP_ADMIN_PERMISSIONS`) ·
A3-19 (révocation du rôle système = procédure exceptionnelle dédiée, hors périmètre) ·
B1 (ligne système immuable ; `is_system` seul marqueur métier) · Aucun trigger
`group_roles` en U3 (service + tests ; réévaluation ultérieure possible).

## 17. Critères de clôture et état

1. Conception validée et clôturée sur le plan documentaire (avis du chef) ✓
2. Quatre notions (§ 5) distinguées et consignées ✓
3. Bootstrap documenté comme opération privilégiée de récupération (§ 6) ✓
4. Limites SQL-externes et chantiers futurs consignés (§ 11–13) ✓
5. Aucune ambiguïté de contrat ouverte (I-1…I-5 résolus) ✓

## 18. Prochaine étape

L'**implémentation U3** fera l'objet d'une demande et d'un **GO distinct** du chef,
strictement limité au périmètre de la section 1. Aucune implémentation, migration, test,
donnée ou opération Git n'a été réalisée dans ce chantier de conception.

## 19. Journal d'implémentation (GO U3 exécuté)

L'implémentation a été réalisée après le GO U3, strictement dans le périmètre de la
section 1. Écarts et précisions constatés à l'exécution, tous documentés ici :

1. **Identité du compte bootstrap (précision C2)** : l'environnement réel montre que
   l'hôte de `USER()` est variable (passerelle Docker, `172.18.0.1`). Le trigger
   `roles_bootstrap_insert_bi` compare donc la **partie username** de `USER()`
   (`SUBSTRING_INDEX(USER(),'@',1) = 'bootstrap_admin'`), la règle de déploiement
   imposant un compte bootstrap **mono-hôte** ; la CLI vérifie en plus l'identité
   complète (auto-vérification, refus fail-closed). `USER()` (utilisateur connectant) est
   bien utilisé, jamais `CURRENT_USER()` (= DEFINER).
2. **Écart de privilège triggers (environnement de dev)** : la création de triggers
   exige `SUPER` (ou `log_bin_trust_function_creators = 1`) quand le binaire log est
   actif — MySQL 1419. La migration 005 pose les triggers de façon **best-effort
   idempotente** (`ensureAuthorizationTriggers`, relancée par chaque `db:migrate`) avec
   un diagnostic explicite : l'absence est un **écart de déploiement**, jamais un
   fallback silencieux ; les couches backend appliquent les mêmes règles en attendant.
3. **Section critique = mutations liées à la transaction** : le scope de la section
   critique (`GuardedTransactionScope`) expose `mutations` **liées au handle de
   transaction** — toute écriture du service passe par là ; un rollback défait ancre,
   contrôles et mutations ensemble. Les méthodes de mutation du port externe ne servent
   qu'aux compositions privilégiées (bootstrap) et aux fixtures de test.
4. **Sémantique mémoire du rollback** : l'adaptateur mémoire (référence fonctionnelle)
   implémente le même atomicité par snapshot/restore de son état — la parité mémoire /
   MySQL est structurelle.
5. **CHECK `permission_id`** : le motif SQL utilise `[.]` (classe de caractères) plutôt
   qu'un backslash échappé, pour éviter toute ambiguïté d'échappement dans le littéral
   de contrainte.
6. **Extensions U2 additives** : `AuthenticationRepository.unlockCredentials`,
   code d'erreur `forbidden`, callback `authorize` (optionnelle, fail-closed) sur
   `AuthDeps`, et l'option `superAdmin` du `RegistrationStore` (composition
   transactionnelle : ancre → refus global `super-admin-exists` → compte → rôle système
   → attachement).

### Journal complémentaire (GO ultérieurs, tous documentés et exécutés)

7. **Procédure D — installation des triggers A3-5 (GO dédié)** : les trois triggers
   sont installés dans une fenêtre de privilège contrôlée : `SET GLOBAL
   log_bin_trust_function_creators = 1` via root (jamais `SET PERSIST`), re-run
   idempotent de `db:migrate` au compte applicatif, restauration immédiate de la
   variable à `0` (garantie même en cas d'échec). Aucun GRANT permanent, aucune
   modification de code ou de migration. Preuves négatives obtenues en transaction
   avec ROLLBACK explicite : anti-promotion 0→1 refusée (errno 1644), INSERT forgé
   refusé par le compte applicatif **et** par root, rôles ordinaires intacts.
8. **Mapping des signaux 1644 (GO corrections code/tests)** : les refus émis par les
   triggers A3-5 (errno 1644 / `ER_SIGNAL_EXCEPTION`, message préfixé
   `authorization: `) sont traduits en `AuthorizationError('system-role')` côté MySQL
   uniquement (`translateA3_5Signal`, couche infra — aucune dépendance du domaine).
   Toute **autre** 1644 reste non classée (`storage-error`) : un signal d'un autre
   module n'est jamais flouté en refus métier. La sémantique métier ne se perd plus en
   `storage-unavailable`.
9. **Adaptation des fixtures et du nettoyage (même GO)** : le seed du rôle système ne
   passe plus par le compte applicatif (le trigger le refuse — c'est la protection en
   action). Gating à deux étages dans la suite MySQL : les tests qui créent
   légitimement la ligne système (conformité système, conferral dynamique, A3-13,
   refus global, preuves descendantes A3-5) ne s'exécutent que sous l'identité
   `MYSQL_BOOTSTRAP_USER`/`MYSQL_BOOTSTRAP_PASSWORD` (compte dédié) ; sans elle, skip
   documenté (jamais silencieux). Le cleanup ne tente **jamais** le DELETE de la ligne
   système (inélémable par le trigger) : il vérifie l'invariant (zéro affectation
   résiduelle) et échoue bruyamment sinon. Aucune désactivation de trigger, aucun
   contournement.
10. **Provisionnement du compte technique (GO dédié)** : `bootstrap_admin@172.18.0.1`
    — mono-hôte, la passerelle du bridge Docker étant la source réelle des connexions
    (vérifiée par sonde `USER()`). Privilèges minimaux : `SELECT, INSERT, UPDATE,
    DELETE` sur `recipe_project.*`, usage global vide (aucun SUPER, aucun DDL, aucun
    accès à une autre base — refus vérifiés). Secret aléatoire, inscrit uniquement
    dans `.env` (non suivi, jamais affiché). `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=true`
    (opt-in déjà prévu par `readMysqlConfig`) est nécessaire au premier login
    `caching_sha2_password` après un redémarrage serveur ; acceptable uniquement en
    développement local — la production exigera TLS, sans ce flag.
11. **Arbitrages finaux validés par le chef** : **(A)** la ligne du rôle système peut
    rester durablement **orpheline** jusqu'au bootstrap réel (état licite, zéro
    détenteur actif) ; **(B)** le nettoyage des tests ne supprime jamais la ligne
    système et vérifie l'absence d'affectations résiduelles ; **(C)** le nom du rôle
    système est `super-admin` — une ligne existante conserve son nom immuable (le
    find-or-create passe d'abord par la propriété `is_system`, le nom est cosmétique).
12. **Écart E1 (correction documentaire, GO dédié)** : la conception nommait
    `BOOTSTRAP_ADMIN_SUPER_ADMIN` et `BOOTSTRAP_ADMIN_SYSTEM_ROLE_NAME` ; le CLI et
    `.env.example` utilisent réellement `BOOTSTRAP_ADMIN_SUPER` et
    `BOOTSTRAP_ADMIN_ROLE_NAME`. Le code est resté maître ; les sections §4 et §6 sont
    alignées sur la configuration réellement exécutable.

Résultats : suite mémoire 20/20, suite MySQL réelle 23/23 (gatée), suite intégrale
**155 fichiers / 1545 tests / 0 échec / 36 skipped** (baseline U2 : 151/1491/36),
typecheck 0 erreur, lint 0 erreur. Aucun commit — état Git laissé au chef.

Résultats consolidés après les GO ultérieurs (triggers, corrections, provisionnement) :
suite intégrale **155 fichiers / 1546 tests / 0 échec / 36 skipped** — les 5 tests
MySQL gated s'exécutent désormais sous l'identité bootstrap (24/24 côté MySQL), le
seul fichier skippé restant est l'héritage Firestore sans émulateur ; typecheck 0,
lint 0 erreur. État MySQL à ce stade (pré-bootstrap, conservé ci-dessus comme
historique) : 3/3 triggers installés, `log_bin_trust_function_creators = 0`,
migrations 001–005, une ligne système active (`super-admin`, `is_system = 1`) **sans
titulaire** (arbitrage A), zéro affectation, compte `bootstrap_admin` mono-hôte DML
minimal. Aucun commit — état Git laissé au chef.

13. **Bootstrap réel du premier Super Admin (GO dédié, exécuté et vérifié)** : le
    CLI officiel (`db:bootstrap-admin`, opt-in `BOOTSTRAP_ADMIN_SUPER`, compte
    technique `bootstrap_admin`) a créé en **une transaction atomique** le compte
    `u-mx9e6u5u-u1rmuyf12n` (username `superadmin`, actif, pré-vérifié) et lui a
    attaché la ligne système **existante**, retrouvée **par la propriété**
    `is_system` (id inchangé `ROL_89800856836742385472`, nom jamais modifié) — le
    find-or-create prévu par la conception, jamais une recréation. Vérifications
    post-bootstrap : un seul rôle système, un seul détenteur actif, registre effectif
    complet accordé dynamiquement, permission inconnue refusée, triggers et variable
    `log_bin_trust_function_creators` intacts, aucun résidu. **Conséquence A3-13** :
    désormais, tout nouveau bootstrap opt-in est refusé globalement
    (`super-admin-exists`) tant qu'un détenteur actif existe — le canal de création
    est clos par la protection elle-même. La ligne système reste immuable (B1) et
    A3-19 (révocation exceptionnelle) reste un chantier futur distinct. Note
    d'exploitation : le mot de passe du compte technique a été réinitialisé de façon
    sécurisée (GO « voie B », jamais affiché) après une perte locale du secret ; les
    privilèges et l'identité mono-hôte du compte sont restés inchangés.
