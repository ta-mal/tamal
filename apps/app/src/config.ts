import { MOCK_API_BASE_URL } from '@tamal/api-client';
import { getPref, removePref, setPref } from './prefs';

/**
 * Where the API lives.
 *
 * The build sets the default (`VITE_API_BASE_URL`, see `.env.example`). A value typed in the
 * diagnostics screen wins and is remembered on the device, so one build can be pointed at a
 * laptop's mock API during a hardware test.
 */

const BUILD_DEFAULT = import.meta.env.VITE_API_BASE_URL ?? MOCK_API_BASE_URL;

export function getApiBaseUrl(): string {
  const value = getPref('apiBaseUrl') ?? BUILD_DEFAULT;
  return value.replace(/\/+$/, '');
}

export function setApiBaseUrl(value: string): void {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === BUILD_DEFAULT) removePref('apiBaseUrl');
  else setPref('apiBaseUrl', trimmed);
}

/** Set by the verification builds only: prints one ticket to this `host:port` on start. */
export const SELFTEST_PRINTER: string | undefined = import.meta.env.VITE_SELFTEST_PRINTER;
