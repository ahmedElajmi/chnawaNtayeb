/**
 * The socle lifecycle states and their ONLY authorized transitions (U1). The workflows
 * that trigger them live elsewhere (Authentication U2, lifecycle U4): this module is the
 * single rule source — a pure state machine, testable without any storage. The
 * pending-deletion block is NOT a state (arbitrage A-8): it is the
 * `deletion_requested_at` column plus the request entity of U4.
 */

import type { UserStatusValue } from './types';

export const USER_STATUSES = ['pending_verification', 'active', 'disabled', 'deleted'] as const;

/** The authorized transitions (socle level):
 *  - verification activates (Authentication, U2);
 *  - an administrator disables/reactivates (any non-deleted state);
 *  - an administrator soft-deletes (any non-deleted state);
 *  - a soft-deleted account can only be restored to active (a full re-authentication is
 *    required afterwards — the sessions were revoked, U2/U4 enforce it). */
const TRANSITIONS: Readonly<Record<UserStatusValue, readonly UserStatusValue[]>> = {
  pending_verification: ['active', 'disabled', 'deleted'],
  active: ['disabled', 'deleted'],
  disabled: ['active', 'deleted'],
  deleted: ['active'],
};

export function isUserStatus(value: unknown): value is UserStatusValue {
  return typeof value === 'string' && (USER_STATUSES as readonly string[]).includes(value);
}

/** Whether the move is authorized (null target or identical state = no transition). */
export function canTransitionUserStatus(from: UserStatusValue, to: UserStatusValue): boolean {
  return from !== to && TRANSITIONS[from].includes(to);
}

/** The transition or a stable reason — the callers translate it (never an exception). */
export function checkUserStatusTransition(
  from: UserStatusValue,
  to: UserStatusValue
): 'unknown-status' | 'same-status' | 'forbidden-transition' | null {
  if (!isUserStatus(from) || !isUserStatus(to)) return 'unknown-status';
  if (from === to) return 'same-status';
  return canTransitionUserStatus(from, to) ? null : 'forbidden-transition';
}
