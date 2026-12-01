import { MOCK_API_BASE_URL } from '@tamal/api-client';

/**
 * Where the API lives.
 *
 * The build sets the default (`VITE_API_BASE_URL`, see `.env.example`). A value typed in the
 * settings panel wins and is remembered on the device, so one build can be pointed at a
 * laptop's mock API during a hardware test.
 */

const STORAGE_KEY = 'tamal.apiBaseUrl';
const BUILD_DEFAULT = import.meta.env.VITE_API_BASE_URL ?? MOCK_API_BASE_URL;

function readOverride(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // private mode, or storage blocked
  }
}

export function getApiBaseUrl(): string {
  const value = readOverride() ?? BUILD_DEFAULT;
  return value.replace(/\/+$/, '');
}

export function setApiBaseUrl(value: string): void {
  const trimmed = value.trim();
  try {
    if (trimmed === '' || trimmed === BUILD_DEFAULT) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, trimmed);
  } catch {
    // Nothing to do: the build default stays in use.
  }
}

/** Set by the verification builds only: prints one ticket to this `host:port` on start. */
export const SELFTEST_PRINTER: string | undefined = import.meta.env.VITE_SELFTEST_PRINTER;
