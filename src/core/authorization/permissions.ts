/**
 * The permission catalogue (A3-7): defined EXCLUSIVELY in code, stable functional ids
 * `domain.action`. There is NO database catalogue — the storage only persists role↔
 * permission assignments. Adding a permission is a code change, never a data migration.
 *
 * An unknown permission is ALWAYS refused — even for the Super Admin (an unknown id is a
 * programming error, never a grant); persisted assignment rows referencing an id removed
 * from the registry are ignored, never implicitly granted.
 */

export type PermissionId = string;

/** The permission that makes an actor an administrator (Authorization management). */
export const ADMIN_PERMISSION = 'authorization.manage' as const;

/** Unlocks an account (Authentication domain, fail-closed service callback). */
export const UNLOCK_ACCOUNT_PERMISSION = 'authentication.accounts.unlock' as const;

/** Publishes catalog content (recipes, ingredients, units, translations, themes). */
export const CATALOG_PUBLISH_PERMISSION = 'catalog.publish' as const;

/** Manages administrative content and team records (workspaces, settings, accounts). */
export const CONTENT_MANAGE_PERMISSION = 'content.manage' as const;

/** The initial registry — extended by code changes ONLY. */
export const AUTHORIZATION_PERMISSIONS: readonly PermissionId[] = [
  ADMIN_PERMISSION,
  UNLOCK_ACCOUNT_PERMISSION,
  CATALOG_PUBLISH_PERMISSION,
  CONTENT_MANAGE_PERMISSION,
];

/** Every permission known to the registry at the current instant of the code — this is
 *  exactly what the system role confers dynamically. */
export const ALL_PERMISSIONS: readonly PermissionId[] = AUTHORIZATION_PERMISSIONS;

/** Canonical shape `domain(.subdomain)*.action`: one or more segments separated by
 *  dots, lowercase, alphanumeric/underscore per segment, every segment starts with a
 *  letter (total length capped at 64 — see isValidPermissionId). Enforced by the service
 *  before any write and by the SQL CHECK (per engine, defense in depth). */
export const PERMISSION_ID_PATTERN = /^[a-z][a-z0-9_]{0,30}(\.[a-z][a-z0-9_]{0,30})+$/;

const PERMISSION_ID_MAX_LENGTH = 64;

export function isValidPermissionId(value: unknown): value is PermissionId {
  return (
    typeof value === 'string' &&
    value.length <= PERMISSION_ID_MAX_LENGTH &&
    PERMISSION_ID_PATTERN.test(value)
  );
}

export function isKnownPermission(value: unknown): boolean {
  return isValidPermissionId(value) && AUTHORIZATION_PERMISSIONS.includes(value);
}
