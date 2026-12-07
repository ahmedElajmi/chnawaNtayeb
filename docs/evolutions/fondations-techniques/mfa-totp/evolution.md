# MFA TOTP U2 — second factor obligatoire pour l'accès privilégié (fondations-techniques)

> Famille : fondations-techniques · Branche : `feature/stock-unification` ·
> Fait suite au Lot 2 (cutover backend U2/U3). Statut : **implémenté et validé**
> (branche de travail, non commité — commit soumis à une autorisation distincte, comme
> chaque lot).

## 1. Objectif

Rendre le second facteur **obligatoire et incontournable** pour tout accès privilégié :
login backoffice, mutations d'équipe (grant/revoke de rôles), déverrouillage de compte,
modification de la politique de mots de passe, changement de mot de passe. Le lot clôt le
seul bloquant de l'audit du Lot 2 : jusqu'ici, un credential U2 d'un compte privilégié
donnait l'accès backoffice avec le seul couple identifiant/mot de passe.

## 2. Décisions appliquées (déjà validées, non rouvertes)

| Décision                                                                         | Application                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MFA obligatoire pour l'accès privilégié — **jamais** un contournement temporaire | `privilegedOf` (U3 `can(ADMIN_PERMISSION)`) → challenge TOTP à chaque login, gates step-up sur les opérations sensibles ; **sans runtime MFA, un login privilégié est refusé** (fail-closed), les endpoints répondent 503                                   |
| Privilégier les bibliothèques éprouvées, sans service payant ni Redis            | **`otpauth@9.6.0`** (MIT, hectorm) — implémentation RFC 6238/4226 complète, une seule dépendance runtime (`@noble/hashes`) ; l'anti-rejeu, la persistence et l'orchestration restent sous contrat U2 (la bibliothèque ne gère pas la consommation atomique) |
| Aucune donnée métier en JSON ; secrets jamais en clair                           | secret TOTP chiffré **AES-256-GCM au repos** (node:crypto natif, box versionnée `v1.<iv>.<ct>.<tag>`, AAD lié au record) ; clé `MFA_ENCRYPTION_KEY` (hex 256 bits) hors base, **fail-closed si absente/invalide**                                           |
| Portabilité MySQL/PostgreSQL                                                     | tables 006 sans type propriétaire, PK composées, `ON CONFLICT`/`INSERT IGNORE` via knex ; anti-rejeu porté par la **clé primaire** `(user_id, timestep)` — un doublon = rejeu refusé                                                                        |
| Bootstrap distinct                                                               | ce lot ne provisionne rien : le bootstrap Super Admin + enrôlement initial reste un chantier séparé (voir § 10)                                                                                                                                             |

Choix de bibliothèque — comparaison menée : `otplib@13.x` (réécriture TS récente, surface
d'API instable d'une major à l'autre) vs `otpauth@9.x` (mature, RFC 6238/4226 complets,
génération/validations QR-friendly, dépendance runtime unique, pas d'advisory ouverte).
`otpauth` retenu ; les contrats maison restent dans le socle U2 (service, dépôts, HTTP).

## 3. Modèle (ports, `server/authentication/mfa/ports.ts`)

- **Enrôlement** : `mfa_enrollments` (pending, secret scellé, TTL) → confirmation par un
  premier code valide → `mfa_credentials` (secret scellé, activation atomique) + **10
  recovery codes** à usage unique (hashés SHA-256, montrés UNE fois).
- **Vérification** : `mfa_totp_used` — PK `(user_id, timestep)` ; le code accepté consomme
  son timestep (fenêtre ±1, 6 chiffres, période 30 s) ; recovery code : guarded UPDATE à
  usage unique.
- **Login à deux temps** : `mfa_challenges` — hash SHA-256 en PK, single-use, TTL 5 min,
  budget 5 échecs, purposes `verify` (compte enrôlé) / `enroll` (privilégié non enrôlé).
  Un challenge n'est **jamais** une session et n'est jamais accepté par `requireSession`.
- **Step-up** : `mfa_stepups` — preuve de ré-authentification récente liée au **hash du
  token de session**, TTL 15 min.
- Politique (`MfaPolicy` en code, non configurable à chaud) : digits 6, period 30, window
  ±1, challengeTtl 5 min, maxFailures 5, stepUpTtl 15 min, recoveryCount 10.

## 4. Orchestration (`service.ts`)

`loginWithMfa(auth, mfa|null, { username, password, rememberMe? })` — L'UNIQUE porte de
login (le handler HTTP et le harnais l'utilisent) :

| Cas                                                   | Résultat                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compte non privilégié non enrôlé                      | session directe + preuve step-up initiale (comportement historique inchangé)                                                                                                                                                                                              |
| Compte non privilégié **enrôlé** (volontaire)         | `mfa-required` purpose `verify` — le second facteur est exigé dès l'enrôlement                                                                                                                                                                                            |
| Compte privilégié enrôlé                              | `mfa-required` purpose `verify`                                                                                                                                                                                                                                           |
| Compte privilégié **non enrôlé** (première connexion) | `mfa-required` purpose `enroll` : le challenge **crée le pending enrollment** et porte l'URI `otpauth://` + le secret (once-shown, gated par la correspondance du mot de passe, jamais journalisés) ; finalisation **uniquement** par `/api/v1/auth/mfa/challenge/enroll` |
| MFA indisponible (`mfa = null`) et compte privilégié  | `refused` — fail-closed                                                                                                                                                                                                                                                   |
| MFA indisponible et compte non privilégié             | session directe (inchangé)                                                                                                                                                                                                                                                |

Le reste du service : `startEnrollment`/`confirmEnrollment`/`replaceEnrollment` (re-enrôlement
avec le facteur courant), `verifyMfaToken` (TOTP + anti-rejeu atomique + recovery),
`issueRecoveryCodes`/`regenerateRecoveryCodes`, `createLoginChallenge`/`consumeLoginChallenge`
(single-use)/`recordChallengeFailure`, `recordStepUp`/`hasRecentStepUp`, `mfaObligationsSatisfied`,
`mfaStatus`, `createSessionAfterMfa` (la réussite du challenge enregistre la preuve step-up
initiale de la session), `disableMfa` — **refusé pour tout compte privilégié** (la perte du
facteur d'un privilégié est une procédure sécurisée, jamais du self-service).

## 5. Surface HTTP (`mfa/httpRoutes.ts`, monté sous `/api/v1/auth/mfa`)

`status` (compteurs seulement — jamais de secret) · `enroll/start` · `enroll/confirm` ·
`enroll/replace` · `verify` · `challenge/enroll` · `recovery/regenerate` · `disable` ·
`step-up`. Limites dédiées (mémoire, instance unique) : verify 10/5 min, enroll 5/h,
write 5/h, step-up 5/15 min ; 503 fail-closed sans dépendances.

Le login U2 (`/api/v1/auth/login`) relaye, quand le résultat est un challenge purpose
`enroll`, `otpauthUri`/`secretBase32` (once-shown) ; sinon `{ mfaRequired, challenge, purpose }`.

**Tentatives bornées (audit R-3)** : la finalisation d'un challenge passe par
`finalizeChallenge` — la vérification court D'ABORD et le challenge n'est consommé que
par un succès (guarded UPDATE single-use) ; un code erroné occasionnel ne coûte plus tout
le parcours (le MÊME challenge revalide), mais chaque refus compte contre le budget
atomique d'échecs (invalidé à épuisement), l'expiration est relue côté serveur à chaque
essai, et deux finalisations concurrentes ne peuvent jamais produire deux sessions (le
perdant perd le guarded UPDATE ; l'anti-rejeu TOTP reste porté par `consumeTimestep`).
Un challenge consommé n'existe plus pour aucune finalisation (repos : `getChallenge`
ignore les lignes `consumed_at`).

## 6. Gates appliquées

| Opération                                                                                                                          | Gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Login backoffice (`POST /admin/api/login`)                                                                                         | login U2 via `loginWithMfa` ; purpose `enroll` **refusé** côté backoffice ; `adminOf` exige en PLUS `mfaObligationsSatisfied` (pas de runtime MFA → refus complet)                                                                                                                                                                                                                                                                                                       |
| Mutations équipe (grant/revoke), unlock, password-policy PUT                                                                       | `withRecentStepUp` : preuve de ré-authentification < 15 min (`STEP_UP_REQUIRED` sinon)                                                                                                                                                                                                                                                                                                                                                                                   |
| **Mutations DataStore sensibles (audit R-2)** : `workspace/publish`, `workspace/unpublish`, `workspace/import`, `settings/publish` | guard centralisé `createSensitiveStepUpGuard` (`authorization/stepUpPolicy.ts`) : session U2 relue fraîchement (révocation, fenêtres, statut), obligations MFA satisfaites (privilégié = enrôlé, fail-closed) et preuve step-up < 15 min de CETTE session — côté serveur uniquement, aucun flag client ; sans runtime MFA le guard refuse (fail-closed). `workspace/save` (brouillon réversible), `settings/polling` (non critique) et les lectures restent sans step-up |

| Change-password (compte connecté) | preuve step-up exigée ; après le changement, preuves de l'utilisateur invalidées et re-enregistrées pour la session courante |
| Disable MFA (compte ordinaire) | preuve step-up récente exigée (audit R-1) — un compte privilégié reste INTERDIT de désactivation |
| Login `/api/v1/auth/login` | passe par `loginWithMfa` (voir § 4) |

### Écritures directes du catalogue public (audit R-2', corrigées)

Les routes génériques `PUT/DELETE /api/data/:name/:id` et les écritures par lot de
`dataRoutes.ts` acceptent aussi les collections publiques (`write: 'publisher'` —
`recipes`, `ingredients`, catégories, `units`, traductions, `languages`) : une écriture
directe y est immédiatement visible des visiteurs. La politique les soumet au MÊME
`createSensitiveStepUpGuard` (fail-closed sans runtime) via le prédicat
`isSensitiveDirectMutation` (`storage/collections.ts`) ; `themes` est traité pareil
(pas d'étape de publication séparée : le document porte son propre `is_published`). Les
brouillons restent ouverts sans step-up : les collections `*_workspace` (lues `admin`,
invisibles jusqu'à la publication du workflow), `migration_*` (admin) et les collections
manager (`matching_scenarios`, `admins`). Côté backoffice, la session enregistre sa
preuve initiale au login MFA (15 min) ; à l'expiration, l'écriture est refusée avec le
code `STEP_UP_REQUIRED`, que le client affiche désormais distinctement
(`err:step-up-required` : « re-authentification récente exigée, reconnectez-vous ») au
lieu d'un générique « écriture refusée » — l'écran de re-preuve MFA complet reste le
Lot 3.

### Binding du runtime (audit D-1/D-2)

Le runtime MFA est lié au monde U2 par **un seul** helper (`mfa/runtime.ts :
`bindMfaRuntime`), utilisé par `app.ts` (production) et le harnais e2e MySQL — l'oracle
de privilège (`privilegedOf`) provient exclusivement de U3 et reste attaché au monde même
sans runtime (le login historique refuse alors tout privilégié). Le harnais mémoire
(`u2World`) attache son runtime par le même contrat. Aucun deuxième orchestrateur de
login n'existe.

## 7. Stockage & migration

Migration **006_mfa** (knex, transactionnelle) : `mfa_enrollments`, `mfa_credentials`,
`mfa_recovery_codes`, `mfa_totp_used` (PK `(user_id, timestep)` = anti-rejeu natif),
`mfa_challenges`, `mfa_stepups` — aucun type propriétaire, aucun JSON métier, portable
MySQL/PostgreSQL. Adaptateurs : `infrastructure/memory/mfaRepository.ts` (référence, Set
pour l'anti-rejeu, single-use des challenges) et `infrastructure/mysql/mfaRepository.ts`
(conflit de PK = rejeu, guarded UPDATE pour recovery/challenge, `onConflict().merge()`).

Configuration locale : `MFA_ENCRYPTION_KEY` (hex 64 caractères = 256 bits) — `readMfaEncryptionKey()`
échoue expressément si la variable est absente ou de mauvaise longueur (jamais de clé par
défaut). Documentée dans `.env.example`.

## 8. Tests

- `secretBox.test.ts` (6) : round-trip, AAD lié au record, rejet d'un box modifié, mauvaise
  clé, format versionné.
- `service.test.ts` : enrôlement/confirmation, activation atomique + recovery codes,
  anti-rejeu TOTP (même timestep refusé), fenêtre ±1, recovery one-shot, challenge
  (single-use, TTL, budget) + **tentatives bornées** (`finalizeChallenge` : échec
  ponctuel non destructeur, budget, succès consommateur unique, concurrence), step-up
  TTL, disable interdit au privilégié, login orchestration.
- `httpRoutes.test.ts` : le parcours HTTP complet avec otpauth réel — login privilégié
  ne rend JAMAIS de session, finalisation enroll (code) → session + recovery codes, verify
  - rejeu refusé, recovery one-shot, gates step-up (STEP_UP_REQUIRED), login backoffice
    gated, compte simple (login direct, enrôlement volontaire → code exigé ensuite), disable
    (403 privilégié / step-up exigé sinon / 200 après re-preuve), status sans secret,
    **retry borné sur le MÊME challenge** (code erroné puis bon code), monde sans runtime
    (privilégié 401 / plain 200). Horloge de harnais contrôlée (un advance = une période).
- `dataRoutes.test.ts` : la politique R-2 (sans preuve → 403 ; preuve d'une AUTRE session
  ≠ preuve ; preuve expirée → 403 ; U3 insuffisant → 403 ; session révoquée → refus ;
  privilégié non enrôlé → 403 ; lectures inchangées).
- `app.test.ts` : **tests d'intégrité du wiring** — sans runtime, un privilégié ne peut
  jamais obtenir de session (401) tandis qu'un simple garde le login U2 ; avec runtime,
  un privilégié ne reçoit jamais de token (challenge).

### Structure des harnais (justification)

- `server/testing/u2World.ts` : monde **mémoire** U2/U3/MFA complet (mêmes contrats que
  les adaptateurs MySQL, runtime lié par le même `bindMfaRuntime`) — la référence des
  suites de routes rapides.
- `server/routes/cutoverU2.e2e-mysql.test.ts` : le parcours **MySQL réel** complet (le
  même binding que `app.ts`) — enrôlement du manager, backoffice two-step, gates DataStore.
- `server/authentication/httpRoutes.e2e-mysql.test.ts` : harnais **U2 pur** (sans port U3)
  — il n'exerce que des comptes simples (lockout, rate limiting, recovery) : aucun
  privilégié ne peut y exister, la division est donc sûre et garde les suites lisibles.
- `server/app.test.ts` : la factory de production (`createApiApp`) — le seul endroit où
  le wiring complet (monde → binding → routes) est vérifié de bout en bout.

## 9. Vulnérabilités traitées / résiduelles

- **B (bloquant audit Lot 2) — traité** : le Super Admin ne peut plus exercer un accès
  privilégié avec le seul mot de passe ; la réauthentification récente existe (step-up 15 min).
- **F-1/F-2 — traités** : l'annuaire (`UserRepository.pageUsers`) recherche maintenant une
  sous-chaîne LITTÉRALE insensible à la casse : `%`/`_`/`!` échappés (`ESCAPE '!'` +
  `LOWER(col) LIKE`), sémantique identique mémoire/SQL, tests dédiés dans les deux suites.
- Réserves conservées : rate limiting mémoire (instance unique, documenté), lectures U3 par
  requête sans cache (choix délibéré de fraîcheur).

## 10. Lot 3 — UX MFA / step-up (parcours client + TTL configurable)

### Fenêtre step-up configurable (serveur seulement)

- `STEP_UP_TTL_SECONDS` (variable d'environnement, lue UNE fois au démarrage par
  `readStepUpTtlSeconds()` — le même patron que `readMysqlConfig`) : par défaut
  **3600 s (une heure)** ; invalide (non entier, < 60 s ou > 86 400 s) → **démarrage
  refusé**, jamais de repli silencieux. Non modifiable par le client.
- Composition : `app.ts` → `bindMfaRuntime(deps, { policy: { stepUpTtlMs } })` — la
  politique des harnais reste `DEFAULT_MFA_POLICY` (15 min) : les tests optent dans
  une fenêtre plus étroite, la production reçoit 3600 s explicitement.
- Toujours : preuve créée UNIQUEMENT après une validation MFA réussie, liée au hash
  du jeton de session, aucun renouvellement par activité, invalidation aux
  transitions sensibles du compte et refus sans session vivante.

### Reprise assistée d'une écriture sensible (R-2/R-2')

- `src/application/backoffice/stepUpRun.ts` (pur, sans framework) : `runSensitive`
  encadre toute écriture susceptible de répondre `err:step-up-required` ; sans
  interpréteur monté (site public, tests) l'écriture s'exécute une fois — le refus
  serveur décide. EXACTEMENT UNE relance après une preuve réussie ; une relance encore
  refusée remonte comme code normal (pas de boucle, pas de rejeu silencieux).
- `src/features/backoffice/shell/StepUpGate.tsx` (monté dans `BackofficePage`) :
  la modal prouve l'identité (mot de passe + TOTP **ou** code de récupération) via
  le endpoint EXISTANT `POST /api/v1/auth/mfa/step-up` (aucun nouveau contrat, le
  service U2 inchangé ; anti-rejeu et budget d'échecs du serveur). Après la preuve
  réussie, le client affiche « Continuer l'action » : la demande métier est
  ré-émise PERTE COMPLETE et le serveur revalide tout (session U2, statut du
  compte, permissions U3, preuve step-up, validations métier, guards). L'intention
  interrompue vit uniquement en mémoire (closure) ; abandon (Échap, croix,
  démontage) = aucun effet, le refus d'origine est retourné à l'appelant.
- A11y : focus initial sur le mot de passe, piège de clavier (Tab) dans le panneau,
  retour du focus à l'élément ouvert, `role=dialog` + `aria-modal` + `aria-label` sur
  le bouton de fermeture, `role=alert` pour les refus. Textes en FR, derja (latin +
  arabe) et arabe littéraire (`clés stepUp*` dans `backofficeTexts.ts`, 4 variantes).
- Utilise `ModalShell` existant (le patron modal du projet) — AUCUNE nouvelle
  dépendance (Radix évalué : redondant avec l'existant et incohérent avec le reste
  de l'interface).
- Écrivains branchés : `sharedCollectionHttp` (écritures génériques R-2'),
  `themesHttp`, `reviewWorkspaceHttp` (`publish/unpublish/import` — R-2 ; les
  erreurs détectent désormais `error.code === 'STEP_UP_REQUIRED'`),
  `accountDirectoryHttp.unlock` (port passé de `boolean` à `WriteResult` —
  déblocage d'un compte = écriture sensible). Le blocage de `workspace/save` reste
  une écriture de brouillon non sensible.

### Idempotence (classification, HORS infrastructure nouvelle)

Aucune clé d'idempotence introduite — inutile dans l'état actuel :

| Opération                                                    | Idempotence                                            | Reprise after step-up sûre ?                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `PUT /api/data/:name/:id`                                    | upsert (pas d'effet de bord)                           | oui                                                                                                     |
| `DELETE`                                                     | suppression définitive (pas d'effet de bord)           | oui                                                                                                     |
| `POST batch` / `replace`                                     | jeu complet de documents                               | oui                                                                                                     |
| `workspace/publish · unpublish · import`, `settings/publish` | commit ATOMIQUE gardé par `expected` (conflit = refus) | oui — un accidentnel double exécution tombe dans le REFUS de conflit, jamais dans une deuxième écriture |

La `STEP_UP_REQUIRED` est produite AVANT tout effet métier (le guard s'exécute
après U2+U3 et avant le store — établi par les tests E2E R-2').
Un doublon volontaire de la même écriture sensible (`PUT` répété avec la même
charge utile) est prouvé sans double effet sur MySQL réel (test E2E dédié) :
l'upsert atterrit sur le même document.

### Connexion MFA du backoffice (client livré dans le même lot)

Le serveur exposait déjà le parcours complet ; la partie CLIENT manquait. Le
login backoffice gère maintenant le `mfa-required` : le modal de connexion
affiche un second formulaire (code à 6 chiffres, `autocomplete=one-time-code`)
et finalise via `finalizeMfaLogin` → `POST /api/v1/auth/mfa/verify`, ce qui
signe la session et vérifie l'accès admin (`/admin/api/verify`) nécessaire. La
séparation sémantique login / step-up tient côté client : le login passe
uniquement par le challenge (`purpose: 'verify'`), le step-up n'en consomme
jamais un. Le contrat serveur ne change pas (zéro endpoint nouveau).
Un compte non-admin obtient le refus générique d'identifiants (pas de
révélation de l'existence de comptes admin) ; un challenge n'est JAMAIS un
token (`token` absent de la réponse du premier pas).

### Tests du lot (+22 — 1630 total)

- Serveur : `mfa/config.test.ts` (défaut 3600, parsing strict, démarrage refusé),
  `mfa/runtime.test.ts` (composition de la politique, age-out suit la fenêtre
  composée, jamais la librairie par défaut).
- Client : `stepUpRun.test.ts` (passthrough, refus autre que step-up, relance
  exacte, abandon, une seule relance) et `StepUpGate.test.tsx` (modal ouverte sur
  `err:step-up-required`, preuve réussie SANS exécution, « Continuer l'action » =
  demande fraîche, code erroné affiché sans exécution + abandon, fenêtre du
  serveur présentée honnêtement, session expirée = intention abandonnée, libellés
  en arabe).
- Client connexion MFA : `BackofficeLoginModal.test.tsx` — le parcours
  complet challenge → code (mauvais code → message, session toujours absente →
  bon code → signée) et les libellés arabes du second formulaire.
- E2E MySQL : parcours backoffice de connexion MFA réel (challenge ≠ token,
  budget d'essais, single-use) + double soumission d'une écriture sensible =
  aucun double effet.

## 10 bis. Lot unifié — rebranchement de l'authentification publique du site

La passerelle du site public vit dans le même lot que la correction de sa
migration : le client appelle DÉSORMAIS `/api/v1/auth/*` (l'ancien préfixe
`/api/auth/*` n'existe plus côté serveur et le fallback SPA qui masquait les
routes mortes avec du HTML — provoquant l'effacement d'une session valide à
chaque hydratation — est neutralisé par un 404 JSON pour tout `/api/*` non
routé).

### Passerelle site (`userAuthHttpGateway.ts`) — réécrite sur le contrat réel

- `login(username, password)` (A-2 : l'identifiant est le USERNAME) → réponse
  one-step `{data:{token,user,session}}` sans aller-retour supplémentaire, ou
  `mfa-required` (compte privilégié enrôlé : AUCUN token n'existe avant le
  second facteur) avec `{challenge, purpose, otpauthUri?, secretBase32?}`.
- `finishMfaLogin(challenge, code)` → `POST /api/v1/auth/mfa/verify` — un
  challenge n'est jamais un token ; le premier pas répond un challenge, le
  second un `token` + une session signée.
- `finishMfaEnrollment(challenge, code)` → `/api/v1/auth/mfa/challenge/enroll`
  (premier login d'un privilégié : l'URI otpauth et le secret sont montrés une
  seule fois, les recovery codes sont rendus à l'utilisateur).
- `register` = compte PENDING, AUCUNE session ; bannière « vérifiez votre
  email », consommation du token de vérification puis resend
  (`{identifier}` — username OU email, jamais un oracle).
- `hydrate` à trois branches : seule une 401 efface la session du device ; une
  réponse malformée, une indisponibilité (4xx/5xx autre, réseau coupé) la
  GARDENT — l'affichage honnête revient à la reconnexion.
- mapping des erreurs U2 → `UserAuthError` (`invalid-credentials`,
  `username-in-use`, `invalid-code`, `too-many-attempts` sur 429,
  `reauth-required` sur `STEP_UP_REQUIRED`), fail-closed partout, aucun HMAC
  résiduel, aucun cookie.

### Profil client (`accountProfileHttpGateway.ts`)

La lecture vient de `/api/v1/auth/me` (le serveur décide le propriétaire de la
session), l'écriture du nouveau `PUT /api/v1/auth/profile` (patch
`firstName/lastName/phone — chaîne vide = effacé/preferredLanguage`,
revalidé serveur, audit `profile-updated`). L'ADRESSE reste un champ DEVICE
(`profile_address` dans localStorage, fusionné en lecture, jamais envoyé au
compte) — helpers `readDeviceAddress`/`saveDeviceAddress` ajoutés côté
`userSession.ts`.

### Le site public face au MFA

Le visiteur connecté au site reste un compte client NON privilégié : son login
n'exige jamais de second facteur tant qu'il n'est pas enrôlé. Un client enrôlé
suivrait le même challenge que le backoffice (le contrat serveur ne fait
aucune exception) ; le parse du `mfa-required`, le formulaire de code et le
`finishMfaLogin` sont donc déjà branchés dans la passerelle du site.

### Suite d'intégration RÉELLE du site (`siteAuth.integration.test.ts`, +12)

La passerelle NON mosquée roule contre le VRAI `createApiApp` (monde U2/U3 en
mémoire, serveur Express réel, fetch reliais sur l'origine de test) et couvre :
login standard / mfa-required sans token, verify avec un TOTP RÉEL (la
consommation anti-rejeu du timestep au confirm d'enrôlement est RESPECTÉE — le
code de résolution arrive sur la fenêtre suivante, comme un vrai appareil),
mauvais code refusé budget borné, rejeu du même challenge refusé, finalisation
par recovery code, enrollment privilégié avec otpauth once-shown, hydratation
reload + survie d'une panne réseau, token mort effacé par une 401 exacte,
logout qui révoque côté serveur, register PENDING + verify/resend, critères de
mot de passe camelCase, changement de mot de passe, 404 JSON sur `/api/auth/*`
(plus jamais la page SPA), invité = pure session device, profil lu via
`/me` et écrit via `PUT /profile` (displayName dérivé serveur).

## 11. Hors périmètre (restant)

Bootstrap (provisionnement du Super Admin + enrôlement initial — conception déjà clôturée,
exécution au lot dédié), procédure de récupération d'un
privilégié ayant perdu son facteur (procédure opérationnelle sécurisée, jamais self-service).
Le rebranchement du SITE PUBLIC est clos (§ 10 bis).

## 12. Validation

Suite complète, `tsc --noEmit`, lint, build et état du Super Admin réel : voir le rapport du
lot (thread). Aucun commit — le working tree reste en attente d'autorisation.
