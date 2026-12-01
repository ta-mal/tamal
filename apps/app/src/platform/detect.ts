import { Capacitor } from '@capacitor/core';
import type { PlatformKind } from './types';

/** Which shell this is. Everything platform-specific branches on it, in `platform/index.ts`. */
export function detectPlatformKind(): PlatformKind {
  // Tauri injects this object into its webview before any page script runs.
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return 'desktop';
  const capacitor = Capacitor.getPlatform();
  if (capacitor === 'ios' || capacitor === 'android') return capacitor;
  return 'web';
}
