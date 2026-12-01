import { getPlatform } from '../platform';
import { migrate } from './schema';
import type { LocalDb } from './types';

/**
 * Opens the local database of the shell the app runs in and brings its schema up to date.
 * Each shell has its own driver (`platform/shells/`), imported on demand so a platform only
 * loads its own.
 */
export function openLocalDb(): Promise<LocalDb> {
  // One connection for the whole app, however many times a component asks for it.
  opening ??= open();
  return opening;
}

let opening: Promise<LocalDb> | undefined;

async function open(): Promise<LocalDb> {
  const db = await getPlatform().openDatabase();
  await migrate(db);
  return db;
}
