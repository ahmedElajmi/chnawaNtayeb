import { withoutUndefined } from '@/core/shared';
import type { Versioned } from '@/core/sync';
import type { RemoteChanges, SharedCollectionSource, SharedCollectionWriter, WriteResult } from '@/application';
import { runSensitive } from '@/application/backoffice/stepUpRun';
import { dataPoller } from './dataPoller';
import { deleteDoc, isEmptyCollection, putDoc, putDocs, replaceDocs, storedDoc, type HttpWriteResult } from './dataApi';

/**
 * HTTP adapter of a shared collection (recipes, ingredients, categories…): the source
 * follows the batched change feed through the page's shared poller, the writes go to the
 * data endpoints. The server stamps every revision, exactly like Firestore did — the
 * domain (SyncedCollectionStore, IndexedDB cache) is untouched.
 */

function writeResult(result: HttpWriteResult, name: string): WriteResult {
  return result.ok
    ? { ok: true }
    : {
        ok: false,
        error:
          result.error === 'err:write-refused'
            ? 'err:write-refused'
            : result.error === 'err:step-up-required'
              ? 'err:step-up-required' // recent re-authentication required (R-2' policy)
              : `err:${name}:unreachable`,
      };
}

export function createHttpSharedCollection<T extends Versioned>(name: string) {
  const source: SharedCollectionSource = {
    follow(since, onChanges, onError) {
      dataPoller.follow(name, since, (changes) => onChanges(changes satisfies RemoteChanges), onError);
      return () => dataPoller.stop(name);
    },
  };

  // Every write of a public-catalog collection can be refused by the R-2' step-up
  // policy: it is offered to the assisted continuation (the modal proves the identity,
  // the USER relaunches — these writes are idempotent, so one retry is safe).
  const writer: SharedCollectionWriter<T> = {
    async put(item) {
      const result = await runSensitive(() => putDoc(name, item.id, storedDoc(item)));
      if (result.ok) dataPoller.refresh();
      return writeResult(result, name);
    },

    async remove(id) {
      const result = await runSensitive(() => deleteDoc(name, id));
      if (result.ok) dataPoller.refresh();
      return writeResult(result, name);
    },

    async putAll(items) {
      const result = await runSensitive(() => putDocs(name, items.map(storedDoc)));
      if (result.ok) dataPoller.refresh();
      return writeResult(result, name);
    },

    async replaceAll(items) {
      const result = await runSensitive(() =>
        replaceDocs(
          name,
          items.map((i) => withoutUndefined(storedDoc(i)))
        )
      );
      if (result.ok) dataPoller.refresh();
      return writeResult(result, name);
    },

    async isEmpty() {
      return isEmptyCollection(name);
    },
  };

  return { source, writer };
}
