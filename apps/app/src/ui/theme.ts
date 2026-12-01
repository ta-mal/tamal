import { getPref, removePref, setPref } from '../prefs';

/**
 * Light or dark. The app follows the system unless the person chose one in the account menu.
 *
 * The choice is `data-theme` on <html>, which `tokens.css` reads. `public/theme-boot.js` sets
 * it before the first paint (so a chosen theme never flashes); it reads the same key as here.
 */

export type ThemeChoice = 'system' | 'light' | 'dark';

export function getThemeChoice(): ThemeChoice {
  const saved = getPref('theme');
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

/** Paints the browser's own bar (the status bar of a phone, the title bar of a PWA) like the app's. */
function syncThemeColor(): void {
  const bar = getComputedStyle(document.documentElement).getPropertyValue('--bar').trim();
  if (bar !== '') document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar);
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
  syncThemeColor();
}

export function setThemeChoice(choice: ThemeChoice): void {
  if (choice === 'system') removePref('theme');
  else setPref('theme', choice);
  applyTheme(choice);
}

/** Call once at start: applies the saved choice and follows the system when it changes. */
export function startTheme(): void {
  applyTheme(getThemeChoice());
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);
}
