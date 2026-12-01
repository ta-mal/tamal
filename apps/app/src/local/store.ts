import { applyPull, applySnapshot } from './apply';
import { checkDatabase } from './check';
import { createCommands, type DeviceMemo } from './commands';
import { type CoreOptions, createCore, tags } from './core';
import { ensureDevice, setFolioPrefix } from './device';
import type { LocalStore } from './index';
import { createOutbox } from './outbox';
import { prune } from './prune';
import { readStateText } from './queries';

/**
 * The local store itself: the connection, the write lock, and everything that writes
 * (`commands.ts`, `apply.ts`, `outbox.ts`). The app does not import this file: it gets a
 * `LocalStore` from `index.ts`, which loads this one the first time the database is used, so a
 * person who never sells never downloads it.
 */
export function createStore(options: CoreOptions): LocalStore {
  const core = createCore(options);
  const memo: DeviceMemo = { known: null };
  return {
    ready: core.ready,
    read: core.read,
    subscribe: core.subscribe,
    actingAs: (staffId) => createCommands(core, staffId, memo),
    device: {
      identity: () => core.write(ensureDevice),
      pair: (folioPrefix) => {
        memo.known = null;
        return core
          .write((tx) => setFolioPrefix(tx, folioPrefix))
          .finally(() => {
            memo.known = null;
          });
      },
    },
    incoming: {
      snapshot: (snapshot) => applySnapshot(core, snapshot),
      pull: (page) => applyPull(core, page),
      cursor: () =>
        core.read({
          key: ['cursor'],
          tags: [tags.state],
          run: (db) => readStateText(db, 'cursor'),
        }),
    },
    outbox: createOutbox(core),
    check: () => checkDatabase(core),
    prune: (keepDays) => prune(core, keepDays),
  };
}
