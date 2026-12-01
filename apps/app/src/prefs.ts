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
  | 'printer'
  | 'paper'
  | 'bigMenu'
  /** TEMPORARY (`local/demoPairing.ts`): the location this device sells at, until #141. */
  | 'posLocation';

export function getPref(key: PrefKey): string | null {
  return getPlatform().prefs.get(key);
}

export function setPref(key: PrefKey, value: string): void {
  getPlatform().prefs.set(key, value);
}

export function removePref(key: PrefKey): void {
  getPlatform().prefs.remove(key);
}
