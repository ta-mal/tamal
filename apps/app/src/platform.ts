import { Capacitor } from '@capacitor/core';

/** The shell the web app is running in. Everything platform-specific branches on this. */
export type Platform = 'ios' | 'android' | 'desktop' | 'web';

export function getPlatform(): Platform {
  // Tauri injects this object into its webview before any page script runs.
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return 'desktop';
  const capacitor = Capacitor.getPlatform();
  if (capacitor === 'ios' || capacitor === 'android') return capacitor;
  return 'web';
}
