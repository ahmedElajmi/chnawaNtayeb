# Cutover Backend U2/U3 — Lot 2 (fondations-techniques)

> Famille : fondations-techniques · Branche : `feature/stock-unification` ·
> Précédé par : Lot 1 (exposition HTTP U2, `requireSession` unifié).
> Statut : implémenté et validé (branche de travail, non commité — commit soumis à une
> autorisation distincte, comme chaque lot).

## 1. Objectif

Raccorder **tous les consommateurs backend restants** à U2 (authentification) et U3
(permissions), puis **supprimer intégralement l'ancien mécanisme HMAC** et les anciens
rôles `publisher` / `manager` / `admin` — hard cutover, sans coexistence, sans mapping,
sans fallback, sans migration de comptes.

## 2. Décisions appliquées (déjà validées, non rouvertes)

| Id | Décision |
|----|----------|
| D-B | Backoffice 100 % U2/U3 : une seule source d'identité, une seule source de permissions |
| D-C | Invités **locaux uniquement** : plus aucune session serveur `guest` |
| D-F | Hard cutover : anciennes sessions invalidées, aucune compatibilité temporaire |
| — | Aucun mapping ni alias des anciens rôles ; les droits proviennent du registre U3 en code |
| — | Super Admin préservé (`superadmin`, rôle système `super-admin` immuable) ; **MFA requis pour l'accès backoffice** conformément aux règles U2 (le rôle système seul ne suffit plus) |
| — | Portabilité MySQL/PostgreSQL : aucune nouvelle dépendance moteur, aucun trigger nouveau |

## 3. Cartographie avant → après

| Consommateur | Ancien mécanisme | Nouveau mécanisme |
|---|---|---|
| `storage/identity.ts` | HMAC backoffice (`verifySessionToken`) + session user HMAC `employee` + rights contract `admins/{uid}` | **Supprimé** — remplacé par `server/authorization/identityHttp.ts` : session U2 (`requireSession` via `createUserSessionHttpBridge`) + permissions U3 (`AuthorizationReadPort.can`) |
| `kitchenRoutes.sessionOf` | `verifyUserSessionToken` (HMAC user, kind client/employee) | Pont U2 unifié injecté (`users/sessions/settings` MySQL) ; propriété serveur inchangée (doc indexée par `session.sub` = `user.userId`) |
| `backofficeAuthRoutes` | Login statique env (`ADMIN_USERNAME/PASSWORD/SECRET`) + HMAC 8 h, alias `/api/auth/admin-login` etc. | **Supprimé** — `server/authorization/backofficeHttpRoutes.ts` : login **U2** (`login`) + porte U3 `authorization.manage` vérifiée fraîchement à CHAQUE opération, `GET /admin/api/verify` → `{ valid, user, roleIds }` U3 |
| `accountRoutes` (employés) | `createAccount` legacy (users/{uid}+auth/{uid}, type `employee`) | **Supprimé** — les membres d'équipe sont des comptes U2 avec rôles U3 (`grantRoleToUser` par un acteur `authorization.manage`) |
| Routes `/api/auth/*` legacy (`server/auth/routes.ts`) | HMAC + policy DataStore + invités signés | **Supprimées** — remplacées par `/api/v1/auth/*` (Lot 1) ; `policy.ts` legacy supprimé |
| Rôles `publisher`/`manager`/`admin` | rights contract `can_publish`/`can_manage` sur `admins/{uid}` | **Supprimés sans mapping** — permissions U3 du registre en code : `catalog.publish`, `content.manage` |
| Team management client (`scenariosAndTeamHttp`) | `/api/data/admins` (PUT/DELETE du record `admins`) | Routes conservées **côté contrat HTTP** (Lot 3 décidera de l'écran), gated par l'identité U3 (`canPublish`/`canManage`) ; la gestion d'équipe SERVEUR est désormais les mutations U3 (`POST/DELETE /admin/api/authorization/users/:id/roles`) |
| `/admin/api/accounts` + lookup (annuaire) | Pagination du `users` du DataStore (peuplé par le register legacy) | **Lue depuis U2** : `UserRepository.pageUsers` (nouveau port paginé : search insensible à la casse sur e-mail/username/nom affiché, keyset `username`, total) + `findByEmail` ; fail-closed 503 sans dépôt U2 |
| `app.ts` | `backofficeAuthConfig` (secret HMAC env) transmis à toutes les routes | `AppDependencies { u2?, u3?, vision }` : les adaptateurs MySQL restent le défaut de production ; les tests injectent le monde mémoire U2/U3 ; **sans U2, chaque route authentifiée est fail-closed** (401/503), jamais un fallback |

## 4. Nouveaux modules

- **`server/authorization/identityHttp.ts`** — `createU3IdentityResolver({ verifyBearerToken, authorization })` : la session (U2) donne le sujet, la permission (U3) donne les droits ; `owner` = détenteur de `authorization.manage` (aucun statut privileged implicite) ; **aucun droit si aucune session U2 valide** (token étranger, invité, session révoquée → visiteur). Structure : `Identity { owner, canPublish, canManage }` conservée (contrats de routes inchangés). Registre U3 étendu EN CODE : `catalog.publish`, `content.manage` (`src/core/authorization/permissions.ts`) — le rôle système les confère dynamiquement.
- **`server/authorization/backofficeHttpRoutes.ts`** — le backoffice sur U2/U3 : `POST /admin/api/login` (limiteur dédié 5/15 min, échec générique 401) = login U2 + porte U3 `authorization.manage` (compte authentifié non administrateur → 401 générique, sans révéler l'existence du compte) ; `GET /admin/api/verify` → `{ valid, user, roleIds }` ; mutations d'équipe = U3 uniquement (`grantRoleToUser`/`revokeRoleFromUser`, section critique gardée, invariant dernier-admin, rôle système protégé) ; déverrouillage via U2 `unlockAccount` gate U3 ; politique de mots de passe servie depuis `SecuritySettingsRepository` U2 ; 503 fail-closed sans dépendances.
- **`server/testing/u2World.ts`** — harnais mémoire partagé (`createU2TestWorld`) : comptes ACTIFS + sessions U2 réelles via le service `login`, rôles U3 via `createRole`/`grantUserRole` — le même contrat que les adaptateurs MySQL.
- **`server/routes/cutoverU2.e2e-mysql.test.ts`** — le parcours cutover de bout en bout sur le MySQL réel (voir § 9).

## 5. MFA — note de cohérence

Le mécanisme TOTP n'existe pas encore dans le codebase (chantier U2 dédié). Le Lot 2
**n'invente aucun mécanisme parallèle et n'ouvre aucun contournement** : l'accès backoffice
est porté par la permission U3 `authorization.manage` (deny-by-default, relecture fraîche),
et le Super Admin réel conserve son rôle système `super-admin` (qui confère, dynamiquement,
toutes les permissions du registre). Lorsque l'enrôlement TOTP U2 existera, son application
« accès privilégié » se branchera sur CES MÊMES portes (login backoffice, mutations
d'équipe) — aucune nouvelle surface d'autorisation ne sera nécessaire.

## 6. Sécurité

- Transport : `Authorization: Bearer` opaque — pas de cookie d'authentification, la classe
  CSRF reste éliminée par construction ; aucun changement d'état en GET.
- Rate limiting : limites dédiées conservées/créées (login backoffice 5/15 min avec
  `skipSuccessfulRequests`).
- Audit : `SecurityAudit` injectable, événements `login`, `login-failure`, `logout`,
  `forbidden` — jamais de secret.
- Anciennes sessions HMAC : **invalidées par suppression du vérificateur** (aucun token
  ancien ne peut être validé — le code n'existe plus).
- Revue sémantique des occurrences résiduelles de `admin`/`publisher`/`manager` : elles
  désignent exclusivement des NIVEAUX D'ACCÈS DE COLLECTION du DataStore legacy
  (`server/storage/collections.ts` : `read: 'public'|'admin'|'server'`,
  `write: 'publisher'|'manager'|'server'`) — la politique de protection des collections,
  PAS des rôles de comptes. L'identité qui les alimente provient d'un point unique
  (`dataRoutes` : `identity.canManage ? 'admin' : 'public'`) ; les décisions sont toutes
  portées par U3 (`canPublish`/`canManage`/`can`). Aucun alias de rôle utilisateur ne
  subsiste.

## 7. Portabilité SQL

Aucune nouvelle dépendance moteur : filtrage par uid, transactions knex, aucun JSON
métier, aucun trigger nouveau, aucune dépendance Redis. Les dettes préexistantes
(`GET_LOCK` migrations, triggers A3-5) restent inchangées et hors périmètre.

## 8. Bootstrap futur (hors périmètre d'exécution)

Le déploiement devra provisionner : les référentiels (`db:seed-referentials`), le premier
Super Admin (`db:bootstrap-admin`), l'enrôlement MFA du compte système. La conception
complète du bootstrap est clôturée dans le lot documentaire prévu.

## 9. Tests

- **Unitaires/intégration (mémoire)** : resolver U3 (`server/authorization/identityHttp.test.ts`
  : visiteur / token étranger / compte sans permission / `authorization.manage` /
  `catalog.publish` / `content.manage` / permission inconnue) ; les suites kitchen
  (`kitchenRoutes`, `kitchenHistory`, `kitchenRegistryPreload`, `kitchenProtocolGate`,
  `kitchenStockConvergence`, `kitchenRoutes.stock`), `dataRoutes` et `app` ont été migrées au
  pont U2 unifié (comptes actifs + sessions réelles via le harnais `u2World`).
- **E2E MySQL réel** (`server/routes/cutoverU2.e2e-mysql.test.ts`, 6/6) : login backoffice
  du manager (U2 + `authorization.manage`) ; refus générique d'un compte U2 réel sans la
  permission ; kitchen via le pont unifié (token forgé → 401) ; annuaire + lookup lus depuis
  les comptes U2 (manager only, 403 anonyme et non-manager) ; mutation d'équipe par les
  ports U3 (grant puis revoke) ; assertion LECTURE SEULE que le rôle système du Super Admin
  réel est intact ; fixtures entièrement nettoyées (résidu zéro, ordre FK respecté).
- **Régressions** : Stock L3 9/9 (contrats inchangés, pont unifié), suite complète
  **1569 passed / 0 failed / 38 skipped** (157 fichiers), `tsc --noEmit` 0 erreur, lint
  **0 erreur** (6 warnings préexistants sur des fichiers hors périmètre, vérifiés identiques
  sur HEAD propre), build de production OK.
- **Scans d'absence legacy** : plus aucun `verifyUserSessionToken`/`createUserSessionToken`/
  `BackofficeAuthConfig`/`getBackofficeAuthConfig`/`setSessionCookie`/alias `/api/auth/*`/
  `/api/accounts/employees`/`sync-lists` dans `server/` ni `src/` ; `server/auth/` ne conserve
  plus que `hashers.ts` (+ son test), consommé par le service U2 (Argon2id). Aucun
  double-write, aucun fallback : les mentions « fallback » restantes du code sont des
  commentaires fail-closed.
