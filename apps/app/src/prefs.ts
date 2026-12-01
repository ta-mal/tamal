/**
 * Small per-device preferences (the printer's address, the paper width). Not business data:
 * that lives in the local database. localStorage is fine here because losing it costs nothing.
 */

export type PrefKey = 'printer' | 'paper' | 'bigMenu';

export function getPref(key: PrefKey): string | null {
  try {
    return window.localStorage.getItem(`tamal.${key}`);
  } catch {
    return null;
  }
}

export function setPref(key: PrefKey, value: string): void {
  try {
    window.localStorage.setItem(`tamal.${key}`, value);
  } catch {
    // Storage blocked: the preference lasts until the app closes.
  }
}
