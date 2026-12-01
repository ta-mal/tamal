import { getPlatform } from './platform';

/**
 * Small per-device preferences (the theme, the printer's address, the paper width). Not
 * business data: that lives in the local database. Losing a preference costs nothing.
 *
 * Every key is named here, so two screens never use the same one by accident.
 */
export type PrefKey =
  | 'theme'
  | 'apiBaseUrl'
  // The diagnostics screen's own test printer (#138).
  | 'printer'
  | 'paper'
  | 'bigMenu'
  // The printers of this device and its print queue (#167): written by `printing/config.ts`
  // and `printing/queue.ts` through `platform.prefs`, named here so nothing else takes them.
  | 'printers'
  | 'printQueue';

export function getPref(key: PrefKey): string | null {
  return getPlatform().prefs.get(key);
}

export function setPref(key: PrefKey, value: string): void {
  getPlatform().prefs.set(key, value);
}

export function removePref(key: PrefKey): void {
  getPlatform().prefs.remove(key);
}
