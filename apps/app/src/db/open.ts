import { getPlatform } from '../platform';
import { migrate } from './schema';
import type { LocalDb } from './types';

/**
 * Opens the local database for the shell the app runs in and brings its schema up to date.
 * The drivers are imported on demand so each platform only loads its own.
 */
export function openLocalDb(): Promise<LocalDb> {
  // One connection for the whole app, however many times a component asks for it.
  opening ??= open();
  return opening;
}

let opening: Promise<LocalDb> | undefined;

async function open(): Promise<LocalDb> {
  const platform = getPlatform();
  let db: LocalDb;
  if (platform === 'ios' || platform === 'android') {
    db = await (await import('./drivers/capacitor')).openCapacitorDb(platform);
  } else if (platform === 'desktop') {
    db = await (await import('./drivers/tauri')).openTauriDb();
  } else {
    db = await (await import('./drivers/wasm')).openWasmDb();
  }
  await migrate(db);
  return db;
}
