/**
 * The PRIVILEGED system-role port (U3) — the ONLY write path for `is_system`. It is NOT
 * part of the ordinary mutation surface and is consumed exclusively by the privileged
 * bootstrap composition (bootstrap-cli via the registration composition). The ordinary
 * role creation (`RoleRepository.create`) can NEVER produce a system role.
 *
 * Design (validated): the system role is found BY PROPERTY (`is_system = 1`), never by
 * name; its creation happens inside the bootstrap's single transaction; the adapters
 * carry no other write path for `is_system` (the column never appears in any UPDATE).
 */

import type { Role } from '@/core/authorization';

export interface SystemRoleStore {
  /** The unique system role when it exists (found by property, never by name). The
   *  optional `within` handle is the CALLER'S transaction (adapter-specific, opaque to
   *  the service) — the bootstrap reads it inside its own transaction. */
  findSystemRole(within?: unknown): Promise<Role | null>;
  /** Creates the system role inside the CALLER'S transaction (the bootstrap
   *  composition). The name is cosmetic, supplied by the bootstrap configuration.
   *  Concurrency-safe: on a unique collision the caller re-reads by property. */
  createSystemRole(name: string, now: number, within?: unknown): Promise<Role>;
  /** Idempotent attachment of the system role to a freshly created account, inside the
   *  CALLER'S transaction. Called only by the bootstrap when no active holder exists. */
  attachSystemRoleToUser(userId: string, roleId: string, now: number, within?: unknown): Promise<void>;
}
