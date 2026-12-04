/**
 * The Authorization READ port (U3) — the only authorization surface ordinary consumers
 * ever see. It exposes NO mutation method: the mutable ports live in `mutationPorts.ts`
 * (not re-exported by any public entry) and the privileged bootstrap port in
 * `systemRolePort.ts`. Structure guarantees the read-only nature.
 *
 * No MySQL anywhere; the engine specifics (locking, isolation, error translation) stay
 * in the adapters.
 */

import type { PermissionId, UserAuthorizationView } from '@/core/authorization';

/** The coherent Authorization view of one user — null when the user is unknown. Every
 *  decision (`can`, `effectivePermissionsFor`) re-reads it: NO permission cache; a
 *  revocation is effective for any decision whose snapshot starts after its commit. */
export interface AuthorizationReadPort {
  /** One coherent multi-table snapshot; `null` when the user does not exist. */
  loadUserAuthorization(userId: string): Promise<UserAuthorizationView | null>;
  /** The effective permissions, freshly computed (deny-by-default: unknown user → []). */
  effectivePermissionsFor(userId: string): Promise<string[]>;
  /** The single decision — deny-by-default (unknown user or unknown permission → false). */
  can(userId: string, permissionId: PermissionId | unknown): Promise<boolean>;
}

/** The scope handed to the work running INSIDE a guarded transaction: the anchor has
 *  already been acquired (FIRST statement of the transaction) and every read below sees
 *  the post-commit state of any previous execution. `countActiveAdminHolders` counts the
 *  ACTIVE effective holders of `authorization.manage` (system role, direct roles and
 *  group-carried roles — the exact same model as `can()`). */
export interface GuardedTransactionScope {
  loadUserAuthorization(userId: string): Promise<UserAuthorizationView | null>;
  countActiveAdminHolders(): Promise<number>;
  /** The mutable operations (and role/group reads), BOUND to the guarded transaction:
   *  every write the service performs inside the critical section goes through this —
   *  a rollback undoes them together with the anchor. The outer port's own mutation
   *  methods are reserved for the privileged FIXTURE/bootstrap compositions. */
  mutations: import('./mutationPorts').AuthorizationMutationPort;
}

/** The critical-section gate: opens the transaction, takes the anchor FIRST, then runs
 *  the work; any thrown error rolls the transaction back (nothing partial survives).
 *  Fail-closed when the anchor is missing, unreachable or times out. */
export interface AuthorizationCriticalSection {
  runGuarded<T>(work: (tx: GuardedTransactionScope) => Promise<T>): Promise<T>;
}

/** Errors of the Authorization services (stable codes; the HTTP layer translates later,
 *  U5). No engine detail ever travels in `reason` beyond diagnostics. */
export type AuthorizationErrorCode =
  | 'invalid-input'
  | 'forbidden'
  | 'unknown-role'
  | 'unknown-group'
  | 'unknown-permission'
  | 'unknown-user'
  | 'role-name-taken'
  | 'group-name-taken'
  | 'role-in-use'
  | 'group-in-use'
  | 'system-role'
  | 'last-admin'
  | 'super-admin-exists'
  | 'storage-unavailable';

export class AuthorizationError extends Error {
  constructor(
    public code: AuthorizationErrorCode,
    /** Storage detail for the logs, never for the client. */
    public reason?: string
  ) {
    super(code);
  }
}

export type { PermissionId };
