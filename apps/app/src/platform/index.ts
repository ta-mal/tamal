import { detectPlatformKind } from './detect';
import { createLifecycle } from './lifecycle';
import {
  capacitorHaptics,
  capacitorPrinter,
  capacitorSecrets,
  openCapacitorDatabase,
} from './shells/capacitor';
import { openTauriDatabase, tauriHaptics, tauriPrinter, tauriSecrets } from './shells/tauri';
import { openWebDatabase, webHaptics, webPrinter } from './shells/web';
import { createWebKeyValueStore } from './storage';
import type { Platform, PlatformKind } from './types';
import { createWebSecretStore } from './webSecrets';

export type * from './types';
export {
  PrinterError,
  type PrinterErrorCode,
  PrintUnavailableError,
  toPrinterError,
} from './printerError';

/** Every key the app keeps on the device starts with this. */
const STORAGE_PREFIX = 'tamal.';

export function createPlatform(kind: PlatformKind): Platform {
  const prefs = createWebKeyValueStore(STORAGE_PREFIX);
  const shell = {
    ios: {
      printer: capacitorPrinter,
      openDatabase: () => openCapacitorDatabase('ios'),
      secrets: capacitorSecrets('keychain'),
      haptics: capacitorHaptics,
    },
    android: {
      printer: capacitorPrinter,
      openDatabase: () => openCapacitorDatabase('android'),
      secrets: capacitorSecrets('keystore'),
      haptics: capacitorHaptics,
    },
    desktop: {
      printer: tauriPrinter,
      openDatabase: openTauriDatabase,
      secrets: tauriSecrets,
      haptics: tauriHaptics,
    },
    web: {
      printer: webPrinter,
      openDatabase: openWebDatabase,
      secrets: createWebSecretStore(prefs),
      haptics: webHaptics,
    },
  }[kind];
  return {
    kind,
    lifecycle: createLifecycle(kind),
    app: { name: 'Tamal', version: __APP_VERSION__ },
    prefs,
    urlStyle: kind === 'web' ? 'path' : 'hash',
    ...shell,
  };
}

let current: Platform | undefined;

/** The shell this app runs in. One object for the whole app. */
export function getPlatform(): Platform {
  current ??= createPlatform(detectPlatformKind());
  return current;
}
