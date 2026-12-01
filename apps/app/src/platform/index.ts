import { detectPlatformKind } from './detect';
import { createLifecycle } from './lifecycle';
import { capacitorPrinter, openCapacitorDatabase } from './shells/capacitor';
import { openTauriDatabase, tauriPrinter } from './shells/tauri';
import { openWebDatabase, webPrinter } from './shells/web';
import { createUnprotectedSecretStore, createWebKeyValueStore } from './storage';
import type { Platform, PlatformKind } from './types';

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
    ios: { printer: capacitorPrinter, openDatabase: () => openCapacitorDatabase('ios') },
    android: { printer: capacitorPrinter, openDatabase: () => openCapacitorDatabase('android') },
    desktop: { printer: tauriPrinter, openDatabase: openTauriDatabase },
    web: { printer: webPrinter, openDatabase: openWebDatabase },
  }[kind];
  return {
    kind,
    lifecycle: createLifecycle(kind),
    app: { name: 'Tamal', version: __APP_VERSION__ },
    prefs,
    secrets: createUnprotectedSecretStore(prefs),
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
