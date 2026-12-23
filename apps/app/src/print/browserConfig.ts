import type { KeyValue } from './config';

/**
 * Printing from the browser (TM-1406): this computer prints tickets through its own print
 * dialog, to whichever printer it has. A browser cannot open a connection to a network printer,
 * so this is the way to paper until the native shell exists (check H2).
 *
 * The setting lives on the device, like the printers of the shell: which computer prints which
 * station's comanda is a fact of that computer (the kitchen's computer prints "Cocina", the
 * bar's prints "Barra"). Everything read back is checked; what is not understood is left out.
 */
export interface BrowserPrintSettings {
  /** Off: this device prints nothing from the browser (the default: a waiter's phone). */
  enabled: boolean;
  /**
   * True when the browser is started so that `window.print()` prints with no dialog (Chrome
   * with `--kiosk-printing`, see `docs/tamal/10-browser-printing.md`). The app cannot tell, so
   * the person says it: it changes the wording the screen uses and the pause between tickets.
   */
  silent: boolean;
  /** Whether the bill, the receipt and the corte print here. */
  bill: boolean;
  /** Ids of the stations whose comandas do NOT print on this computer. */
  skipStations: readonly string[];
}

export const DEFAULT_BROWSER_PRINT: BrowserPrintSettings = {
  enabled: false,
  silent: false,
  bill: true,
  skipStations: [],
};

const KEY = 'tamal.print.browser';
const VERSION = 1;

export function parseBrowserPrint(raw: string | null): BrowserPrintSettings {
  if (raw === null) return DEFAULT_BROWSER_PRINT;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return DEFAULT_BROWSER_PRINT;
  }
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return DEFAULT_BROWSER_PRINT;
  }
  const value = stored as Record<string, unknown>;
  if (value.version !== VERSION) return DEFAULT_BROWSER_PRINT;
  return {
    enabled: value.enabled === true,
    silent: value.silent === true,
    bill: value.bill !== false,
    skipStations: Array.isArray(value.skipStations)
      ? value.skipStations.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

export interface BrowserPrintStore {
  getState: () => BrowserPrintSettings;
  subscribe: (listener: () => void) => () => void;
  update: (change: Partial<BrowserPrintSettings>) => void;
  /** Whether comandas of this station print here. */
  setStation: (stationId: string, prints: boolean) => void;
  clear: () => void;
}

export function createBrowserPrintStore(kv: KeyValue): BrowserPrintStore {
  let state = parseBrowserPrint(kv.get(KEY));
  const listeners = new Set<() => void>();
  function set(next: BrowserPrintSettings): void {
    state = next;
    kv.set(KEY, JSON.stringify({ version: VERSION, ...next }));
    for (const listener of listeners) listener();
  }
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (change) => {
      set({ ...state, ...change });
    },
    setStation(stationId, prints) {
      const rest = state.skipStations.filter((id) => id !== stationId);
      set({ ...state, skipStations: prints ? rest : [...rest, stationId] });
    },
    clear: () => {
      set(DEFAULT_BROWSER_PRINT);
    },
  };
}
