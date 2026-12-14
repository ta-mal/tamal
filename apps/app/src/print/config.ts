import {
  type PaperWidth,
  PRINTER_MODELS,
  type PrinterModel,
  type PrinterSettings,
} from '@tamal/escpos';

/**
 * The printers of THIS device and which one each kind of ticket goes to.
 *
 * It lives on the device, not on the server: a printer's address is a fact of the restaurant's
 * local network, and whether a device can reach it is a fact of that device (the cashier's
 * tablet and the waiter's phone route differently on purpose). The contract says so too: the
 * printer behind a station is configured on each device. Printing must also work before the
 * network does.
 *
 * It is kept in a small key-value store (`localStorage` in the app). Everything read back is
 * checked: a stored value that is not understood is left out, never thrown.
 */

export interface PrinterConfig {
  id: string;
  /** What people call it: "Cocina", "Caja". */
  name: string;
  /** An IPv4 address or a name on the local network. */
  host: string;
  port: number;
  settings: PrinterSettings;
}

export interface PrintingConfig {
  printers: readonly PrinterConfig[];
  /** Station id to the id of the printer its tickets go to, on this device. */
  stations: Readonly<Record<string, string>>;
  /** The printer for the bill, the receipt and the shift report ("cuenta"). */
  receipts: string | null;
}

export const EMPTY_CONFIG: PrintingConfig = { printers: [], stations: {}, receipts: null };

/** Where a ticket asks to go. The config turns it into a printer of this device. */
export type PrintRoute =
  { to: 'station'; stationId: string } | { to: 'receipts' } | { to: 'printer'; printerId: string };

export function printerFor(config: PrintingConfig, route: PrintRoute): PrinterConfig | null {
  const id =
    route.to === 'station'
      ? config.stations[route.stationId]
      : route.to === 'receipts'
        ? config.receipts
        : route.printerId;
  return config.printers.find((printer) => printer.id === id) ?? null;
}

/** The port every network thermal printer listens on for raw data. */
export const RAW_PORT = 9100;

/**
 * A printer's address as typed: an IPv4 address ("192.168.1.50") or a name on the local
 * network ("cocina.local"). Null when it is neither: no scheme, no port, no path.
 */
export function parseHost(value: string): string | null {
  const host = value.trim().toLowerCase();
  if (host === '' || host.length > 253) return null;
  if (/^[\d.]+$/.test(host)) {
    const parts = host.split('.');
    const valid =
      parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
    return valid ? parts.map(Number).join('.') : null;
  }
  const label = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
  return host.split('.').every((part) => label.test(part)) ? host : null;
}

export function parsePort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value.trim())) return null;
  const port = Number(value.trim());
  return port >= 1 && port <= 65535 ? port : null;
}

const KEY = 'tamal.print.config';
const VERSION = 1;
const MODELS = Object.keys(PRINTER_MODELS) as PrinterModel[];
const PAPERS: readonly PaperWidth[] = [80, 58];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readPrinter(value: unknown): PrinterConfig | null {
  if (!isRecord(value)) return null;
  const { id, name, settings } = value;
  if (!isRecord(settings)) return null;
  const model = MODELS.find((candidate) => candidate === settings.model);
  const paper = PAPERS.find((candidate) => candidate === settings.paper);
  const host = parseHost(typeof value.host === 'string' ? value.host : '');
  const port = parsePort(String(value.port));
  if (typeof id !== 'string' || id === '' || typeof name !== 'string') return null;
  if (model === undefined || paper === undefined || host === null || port === null) return null;
  return { id, name, host, port, settings: { model, paper } };
}

/** Whatever is in storage as a config. Anything that is not understood is left out. */
export function parseConfig(raw: string | null): PrintingConfig {
  if (raw === null) return EMPTY_CONFIG;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return EMPTY_CONFIG;
  }
  if (!isRecord(stored) || stored.version !== VERSION) return EMPTY_CONFIG;
  const printers = (Array.isArray(stored.printers) ? stored.printers : [])
    .map(readPrinter)
    .filter((printer): printer is PrinterConfig => printer !== null);
  const known = new Set(printers.map((printer) => printer.id));
  const stations: Record<string, string> = {};
  for (const [stationId, printerId] of Object.entries(
    isRecord(stored.stations) ? stored.stations : {},
  )) {
    if (typeof printerId === 'string' && known.has(printerId)) stations[stationId] = printerId;
  }
  const receipts =
    typeof stored.receipts === 'string' && known.has(stored.receipts) ? stored.receipts : null;
  return { printers, stations, receipts };
}

/** The little storage the config and the queue need: `localStorage` has this shape. */
export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** `localStorage` as a `KeyValue`. A browser that refuses storage keeps nothing and breaks nothing. */
export function browserKeyValue(): KeyValue {
  return {
    get: (key) => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Storage full or refused: the change lasts until the page closes.
      }
    },
  };
}

export interface PrinterConfigStore {
  getState: () => PrintingConfig;
  subscribe: (listener: () => void) => () => void;
  /** Adds a printer, or replaces the one with the same id. */
  savePrinter: (printer: PrinterConfig) => void;
  /** Removes a printer and everything that was assigned to it. */
  removePrinter: (id: string) => void;
  /** `null` leaves the station without a printer on this device. */
  assignStation: (stationId: string, printerId: string | null) => void;
  assignReceipts: (printerId: string | null) => void;
  /** Forgets every printer and assignment: the tablet left its location. */
  clear: () => void;
}

export function createPrinterConfigStore(kv: KeyValue): PrinterConfigStore {
  let state = parseConfig(kv.get(KEY));
  const listeners = new Set<() => void>();

  function set(next: PrintingConfig): void {
    state = next;
    kv.set(KEY, JSON.stringify({ version: VERSION, ...next }));
    for (const listener of listeners) listener();
  }
  const exists = (id: string | null) =>
    id !== null && state.printers.some((printer) => printer.id === id);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    savePrinter(printer) {
      set({
        ...state,
        printers: exists(printer.id)
          ? state.printers.map((each) => (each.id === printer.id ? printer : each))
          : [...state.printers, printer],
      });
    },
    removePrinter(id) {
      set({
        printers: state.printers.filter((printer) => printer.id !== id),
        stations: Object.fromEntries(
          Object.entries(state.stations).filter(([, printerId]) => printerId !== id),
        ),
        receipts: state.receipts === id ? null : state.receipts,
      });
    },
    assignStation(stationId, printerId) {
      const rest = Object.fromEntries(
        Object.entries(state.stations).filter(([id]) => id !== stationId),
      );
      set({
        ...state,
        stations:
          printerId !== null && exists(printerId) ? { ...rest, [stationId]: printerId } : rest,
      });
    },
    clear() {
      set(EMPTY_CONFIG);
    },
    assignReceipts(printerId) {
      set({ ...state, receipts: exists(printerId) ? printerId : null });
    },
  };
}
