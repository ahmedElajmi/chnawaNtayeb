/**
 * The pure effective-permission rules (U3): deny-by-default, union of direct roles and
 * group-carried roles, inactive elements contribute nothing, inactive users have nothing,
 * the system role confers the registry dynamically. No storage, no clock — everything is
 * injected through the view.
 */

import { ADMIN_PERMISSION, ALL_PERMISSIONS, isKnownPermission } from './permissions';
import type { UserAuthorizationView } from './types';

const activeSystemRole = (view: UserAuthorizationView): boolean =>
  view.userStatus === 'active' &&
  view.roles.some((role) => role.roleStatus === 'active' && role.isSystem);

/** The effective permissions of one user. Deny-by-default: an inactive user (pending,
 *  disabled, deleted) has NOTHING; unknown permission ids persisted in assignments are
 *  filtered out; the active system role yields the whole registry. */
export function effectivePermissions(view: UserAuthorizationView): string[] {
  if (view.userStatus !== 'active') return [];
  const directRoles = view.roles.filter((role) => role.roleStatus === 'active');
  if (directRoles.some((role) => role.isSystem)) return [...ALL_PERMISSIONS];
  const fromRoles = directRoles.flatMap((role) => role.permissions);
  const fromGroups = view.groups
    .filter((group) => group.groupStatus === 'active')
    .flatMap((group) =>
      group.roles.filter((role) => role.roleStatus === 'active').flatMap((role) => role.permissions)
    );
  return [...new Set([...fromRoles, ...fromGroups].filter((id) => isKnownPermission(id)))];
}

/** The single authorization decision. Deny-by-default: an unknown or malformed
 *  permission id is refused for EVERYONE, including the Super Admin. */
export function can(view: UserAuthorizationView, permissionId: unknown): boolean {
  if (typeof permissionId !== 'string' || !isKnownPermission(permissionId)) return false;
  if (view.userStatus !== 'active') return false;
  if (activeSystemRole(view)) return true;
  return effectivePermissions(view).includes(permissionId);
}

/** Whether one user view makes its holder an active effective administrator (the
 *  last-admin guard counts EXACTLY these holders, whatever the grant path). */
export function isActiveAdminHolder(view: UserAuthorizationView): boolean {
  return can(view, ADMIN_PERMISSION);
}

/** The active effective administrators among the given views — the last-admin guard
 *  counts these (system role, direct roles and group-carried roles included). */
export function adminHolderIds(views: UserAuthorizationView[]): string[] {
  return views.filter(isActiveAdminHolder).map((view) => view.userId);
}
