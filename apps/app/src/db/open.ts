import { prepare } from './schema';
import type { LocalDb } from './types';

/**
 * Opens the device's database with the driver of the platform it runs on, at the current
 * schema. Each driver is loaded on demand, so a platform downloads only its own. A database
 * that cannot be brought up to date is closed again, so the next try can own its file.
 */
// TODO: #137 the native shells (Capacitor on iOS and Android, Tauri on desktop) open their
// native SQLite file here; the browser's storage can be evicted, so it must not hold a day of
// unsynced sales (docs/tamal/04-client-stack.md section 4.2).
export async function openLocalDb(onCrash?: () => void): Promise<LocalDb> {
  const { openWasmDb } = await import('./drivers/wasm');
  const db = await openWasmDb(onCrash === undefined ? {} : { onCrash });
  try {
    await prepare(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
