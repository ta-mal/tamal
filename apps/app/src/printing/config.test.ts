import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../platform';
import {
  createPrinterConfigStore,
  EMPTY_CONFIG,
  parseConfig,
  parseHost,
  parsePort,
  type PrinterConfig,
  printerFor,
} from './config';

function memoryPrefs(
  initial: Record<string, string> = {},
): KeyValueStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  };
}

const kitchen: PrinterConfig = {
  id: 'p1',
  name: 'Cocina',
  target: { transport: 'tcp', host: '192.168.1.50', port: 9100 },
  settings: { model: 'epson', paper: 80 },
};
const cashier: PrinterConfig = {
  id: 'p2',
  name: 'Caja',
  target: { transport: 'tcp', host: 'caja.local', port: 9101 },
  settings: { model: 'generic', paper: 58, columns: 32, codePage: 'cp1252', beeper: 'builtin' },
};

describe('parseHost', () => {
  it('accepts an IPv4 address and tidies it', () => {
    expect(parseHost(' 192.168.1.50 ')).toBe('192.168.1.50');
    expect(parseHost('192.168.001.050')).toBe('192.168.1.50');
  });

  it('accepts a name on the local network', () => {
    expect(parseHost('Cocina.local')).toBe('cocina.local');
    expect(parseHost('epson-tm-t20')).toBe('epson-tm-t20');
  });

  it('refuses what is not an address', () => {
    for (const value of [
      '',
      '192.168.1',
      '192.168.1.500',
      '192.168.1.50:9100',
      'http://192.168.1.50',
      '192.168.1.50/print',
      'cocina principal',
      '-cocina.local',
      'a'.repeat(254),
    ]) {
      expect(parseHost(value), value).toBeNull();
    }
  });
});

describe('parsePort', () => {
  it('accepts a port and refuses the rest', () => {
    expect(parsePort('9100')).toBe(9100);
    expect(parsePort(' 515 ')).toBe(515);
    for (const value of ['', '0', '65536', '91x', '-1', '9100.5']) {
      expect(parsePort(value), value).toBeNull();
    }
  });
});

describe('the printers of a device', () => {
  it('starts empty', () => {
    expect(createPrinterConfigStore(memoryPrefs()).getState()).toEqual(EMPTY_CONFIG);
  });

  it('adds, changes and keeps printers across a restart of the app', () => {
    const prefs = memoryPrefs();
    const store = createPrinterConfigStore(prefs);
    store.savePrinter(kitchen);
    store.savePrinter(cashier);
    store.savePrinter({ ...kitchen, name: 'Cocina caliente' });

    const again = createPrinterConfigStore(prefs).getState();
    expect(again.printers.map((printer) => printer.name)).toEqual(['Cocina caliente', 'Caja']);
    expect(again.printers[1]).toEqual(cashier);
  });

  it('routes a station, receipts and a named printer', () => {
    const store = createPrinterConfigStore(memoryPrefs());
    store.savePrinter(kitchen);
    store.savePrinter(cashier);
    store.assignStation('s-kitchen', 'p1');
    store.assignReceipts('p2');
    const config = store.getState();

    expect(printerFor(config, { to: 'station', stationId: 's-kitchen' })?.name).toBe('Cocina');
    expect(printerFor(config, { to: 'station', stationId: 's-bar' })).toBeNull();
    expect(printerFor(config, { to: 'receipts' })?.name).toBe('Caja');
    expect(printerFor(config, { to: 'printer', printerId: 'p1' })?.name).toBe('Cocina');
    expect(printerFor(config, { to: 'printer', printerId: 'gone' })).toBeNull();
  });

  it('takes a station off its printer, and refuses a printer that does not exist', () => {
    const store = createPrinterConfigStore(memoryPrefs());
    store.savePrinter(kitchen);
    store.assignStation('s-kitchen', 'p1');
    store.assignStation('s-kitchen', null);
    store.assignStation('s-bar', 'nope');
    store.assignReceipts('nope');
    expect(store.getState()).toMatchObject({ stations: {}, receipts: null });
  });

  it('leaves what a removed printer printed without a printer', () => {
    const store = createPrinterConfigStore(memoryPrefs());
    store.savePrinter(kitchen);
    store.savePrinter(cashier);
    store.assignStation('s-kitchen', 'p1');
    store.assignStation('s-bar', 'p2');
    store.assignReceipts('p1');
    store.removePrinter('p1');

    expect(store.getState()).toMatchObject({
      printers: [cashier],
      stations: { 's-bar': 'p2' },
      receipts: null,
    });
  });

  it('remembers the stations it was told about, to name them with no network', () => {
    const prefs = memoryPrefs();
    const store = createPrinterConfigStore(prefs);
    let changes = 0;
    store.subscribe(() => {
      changes += 1;
    });
    const stations = [{ id: 's1', name: 'Cocina', kind: 'kitchen' as const }];
    store.rememberStations(stations);
    // The same list again is not a change: nothing renders, nothing is written.
    store.rememberStations([{ id: 's1', name: 'Cocina', kind: 'kitchen' }]);

    expect(changes).toBe(1);
    expect(createPrinterConfigStore(prefs).getState().knownStations).toEqual(stations);
  });

  it('tells its listeners, and stops when asked', () => {
    const store = createPrinterConfigStore(memoryPrefs());
    let changes = 0;
    const stop = store.subscribe(() => {
      changes += 1;
    });
    store.savePrinter(kitchen);
    stop();
    store.savePrinter(cashier);
    expect(changes).toBe(1);
  });
});

describe('what is in storage is not trusted', () => {
  it('reads nothing from what is not a config', () => {
    for (const raw of [null, '', 'not json', '[]', '{"version":99,"printers":[]}', '"text"']) {
      expect(parseConfig(raw), String(raw)).toEqual(EMPTY_CONFIG);
    }
  });

  it('drops a printer that makes no sense and everything that pointed at it', () => {
    const config = parseConfig(
      JSON.stringify({
        version: 1,
        printers: [
          kitchen,
          {
            ...cashier,
            id: 'bad-host',
            target: { transport: 'tcp', host: 'http://x', port: 9100 },
          },
          { ...cashier, id: 'bad-port', target: { transport: 'tcp', host: '10.0.0.2', port: 0 } },
          { ...cashier, id: 'bad-model', settings: { model: 'laser', paper: 80 } },
          { id: 'no-target', name: 'x' },
          'nonsense',
        ],
        stations: { s1: 'p1', s2: 'bad-host', s3: 42 },
        receipts: 'bad-model',
        knownStations: [{ id: 's1', name: 'Cocina', kind: 'kitchen' }, { id: 's2' }, 7],
      }),
    );
    expect(config).toEqual({
      printers: [kitchen],
      stations: { s1: 'p1' },
      receipts: null,
      knownStations: [{ id: 's1', name: 'Cocina', kind: 'kitchen' }],
    });
  });

  it('drops a setting the printer cannot have and keeps the rest', () => {
    const config = parseConfig(
      JSON.stringify({
        version: 1,
        printers: [
          {
            ...kitchen,
            settings: {
              model: 'star-line',
              paper: 58,
              columns: 99,
              codePage: 'cp850',
              cut: 'sideways',
              drawerPin: 5,
              beeper: 'builtin',
            },
          },
        ],
      }),
    );
    // PC850 does not exist on a Star printer in its own mode, and 99 columns on no paper.
    expect(config.printers[0]?.settings).toEqual({
      model: 'star-line',
      paper: 58,
      drawerPin: 5,
      beeper: 'builtin',
    });
  });
});
