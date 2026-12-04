/**
 * The Authorization id generators: the centralized frame of the project
 * (`src/core/shared/entityId.ts` — `PREFIX_<20 random digits>`, CSPRNG, never
 * sequential). The uniqueness retry is bounded; the existence check is injected by the
 * adapters/tests.
 */

import { generateUniqueEntityId } from '@/core/shared/entityId';

export function newRoleId(exists: (id: string) => boolean = () => false): string {
  return generateUniqueEntityId('ROL', exists);
}

export function newGroupId(exists: (id: string) => boolean = () => false): string {
  return generateUniqueEntityId('GRP', exists);
}

/** The asynchronous variants for adapters whose existence check is a query (MySQL):
 *  same bounded-retry guarantee, an async probe instead of a synchronous one. */
const MAX_ATTEMPTS = 5;

export async function newRoleIdAsync(exists: (id: string) => Promise<boolean>): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const id = newRoleId();
    if (!(await exists(id))) return id;
  }
  throw new Error(`no-unique-id-after-${MAX_ATTEMPTS}-attempts`);
}

export async function newGroupIdAsync(exists: (id: string) => Promise<boolean>): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const id = newGroupId();
    if (!(await exists(id))) return id;
  }
  throw new Error(`no-unique-id-after-${MAX_ATTEMPTS}-attempts`);
}
