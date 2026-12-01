import {
  type Beeper,
  type CodePage,
  codePagesOf,
  columnChoices,
  type CutMode,
  type PaperWidth,
  PRINTER_MODELS,
  type PrinterModel,
  type PrinterSettings,
} from '@tamal/escpos';
import type { Station, StationKind } from '@tamal/api-client';
import type { KeyValueStore, PrinterTarget } from '../platform';

/**
 * The printers of THIS device, and which one each kind of ticket goes to.
 *
 * It lives on the device, not on the server, on purpose:
 *
 * - A printer's address is a fact of the restaurant's local network, and whether a device
 *   can reach it is a fact of that device (the waiter's phone and the cashier's PC are not
 *   the same). The contract says so too: "the printer behind [a station] is configured on
 *   each device" (`Station`), and it has no printer anywhere.
 * - Two devices route differently on purpose: the cashier's PC prints receipts on the
 *   printer beside it, a waiter's phone on the one at the bar.
 * - Printing must work with no network and before a device is even paired.
 *
 * It is kept in `platform.prefs`, the simplest storage every shell has. That is the right
 * weight for it today; the interface below is what moves to the local database (#142) when
 * it exists, without a screen noticing. What the contract lacks to back it up is listed in
 * docs/tamal/07-printing.md.
 */

export interface PrinterConfig {
  id: string;
  /** What people call it: "Cocina", "Caja". */
  name: string;
  target: PrinterTarget;
  settings: PrinterSettings;
}

/** A station as this device last saw it, so the screen can name it with no network. */
export type KnownStation = Pick<Station, 'id' | 'name' | 'kind'>;

export interface PrintingConfig {
  printers: readonly PrinterConfig[];
  /** Station id to the id of the printer its tickets go to, on this device. */
  stations: Readonly<Record<string, string>>;
  /** The printer for bills, receipts and the shift report, and the one the cash drawer hangs from. */
  receipts: string | null;
  knownStations: readonly KnownStation[];
}

export const EMPTY_CONFIG: PrintingConfig = {
  printers: [],
  stations: {},
  receipts: null,
  knownStations: [],
};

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

// ---- reading what was stored, trusting none of it -------------------------------------------

const KEY = 'printers';
const VERSION = 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MODELS = Object.keys(PRINTER_MODELS) as PrinterModel[];
const CUTS: readonly CutMode[] = ['partial', 'full', 'none'];
const BEEPERS: readonly Beeper[] = ['none', 'builtin', 'drawer-port'];
const KINDS: readonly StationKind[] = ['kitchen', 'bar', 'other'];

function oneOf<T>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

function readSettings(value: unknown): PrinterSettings | null {
  if (!isRecord(value)) return null;
  const model = oneOf(value.model, MODELS);
  const paper = oneOf<PaperWidth>(value.paper, [80, 58]);
  if (model === undefined || paper === undefined) return null;
  const columns = oneOf(value.columns, columnChoices(model, paper));
  const codePage = oneOf<CodePage>(value.codePage, codePagesOf(model));
  const cut = oneOf(value.cut, CUTS);
  const drawerPin = oneOf<2 | 5>(value.drawerPin, [2, 5]);
  const beeper = oneOf(value.beeper, BEEPERS);
  return {
    model,
    paper,
    ...(columns === undefined ? {} : { columns }),
    ...(codePage === undefined ? {} : { codePage }),
    ...(cut === undefined ? {} : { cut }),
    ...(drawerPin === undefined ? {} : { drawerPin }),
    ...(beeper === undefined ? {} : { beeper }),
  };
}

function readPrinter(value: unknown): PrinterConfig | null {
  if (!isRecord(value) || !isRecord(value.target)) return null;
  const { id, name, target } = value;
  const settings = readSettings(value.settings);
  const host = parseHost(typeof target.host === 'string' ? target.host : '');
  const port = parsePort(String(target.port));
  if (typeof id !== 'string' || id === '' || typeof name !== 'string') return null;
  if (settings === null || host === null || port === null) return null;
  return { id, name, target: { transport: 'tcp', host, port }, settings };
}

/** Whatever is in storage as a config. Anything that is not understood is left out, never thrown. */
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
  const knownStations = (Array.isArray(stored.knownStations) ? stored.knownStations : []).flatMap(
    (station: unknown): KnownStation[] => {
      if (!isRecord(station)) return [];
      const kind = oneOf(station.kind, KINDS);
      return typeof station.id === 'string' && typeof station.name === 'string' && kind
        ? [{ id: station.id, name: station.name, kind }]
        : [];
    },
  );
  return {
    printers,
    stations,
    receipts:
      typeof stored.receipts === 'string' && known.has(stored.receipts) ? stored.receipts : null,
    knownStations,
  };
}

// ---- what a person types ---------------------------------------------------------------------

/**
 * A printer's address as typed: an IPv4 address ("192.168.1.50") or a name on the local
 * network ("cocina.local"). Null when it is neither. No scheme, no port, no path.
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

/** The port every network thermal printer listens on for raw data. */
export const RAW_PORT = 9100;

// ---- the store ---------------------------------------------------------------------------------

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
  /** Keeps the stations the server listed, to name them later with no network. */
  rememberStations: (stations: readonly KnownStation[]) => void;
}

export function createPrinterConfigStore(prefs: KeyValueStore): PrinterConfigStore {
  let state = parseConfig(prefs.get(KEY));
  const listeners = new Set<() => void>();

  function set(next: PrintingConfig): void {
    state = next;
    prefs.set(KEY, JSON.stringify({ version: VERSION, ...next }));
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
    savePrinter(printer) {
      const exists = state.printers.some((each) => each.id === printer.id);
      set({
        ...state,
        printers: exists
          ? state.printers.map((each) => (each.id === printer.id ? printer : each))
          : [...state.printers, printer],
      });
    },
    removePrinter(id) {
      set({
        ...state,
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
      const known = printerId !== null && state.printers.some((each) => each.id === printerId);
      set({ ...state, stations: known ? { ...rest, [stationId]: printerId } : rest });
    },
    assignReceipts(printerId) {
      const known = printerId !== null && state.printers.some((each) => each.id === printerId);
      set({ ...state, receipts: known ? printerId : null });
    },
    rememberStations(stations) {
      const next = stations.map(({ id, name, kind }) => ({ id, name, kind }));
      if (JSON.stringify(next) === JSON.stringify(state.knownStations)) return;
      set({ ...state, knownStations: next });
    },
  };
}
