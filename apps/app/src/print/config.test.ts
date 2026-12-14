import { describe, expect, it } from 'vitest';
import {
  createPrinterConfigStore,
  EMPTY_CONFIG,
  type KeyValue,
  parseConfig,
  parseHost,
  parsePort,
  printerFor,
} from './config';

function memory(initial: Record<string, string> = {}): KeyValue & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    get: (key) => data[key] ?? null,
    set: (key, value) => {
      data[key] = value;
    },
  };
}

const KITCHEN = {
  id: 'p1',
  name: 'Cocina',
  host: '192.168.1.50',
  port: 9100,
  settings: { model: 'epson', paper: 80 },
} as const;

describe('printer addresses as typed', () => {
  it('takes an IPv4 address or a name on the local network, and nothing else', () => {
    expect(parseHost(' 192.168.1.50 ')).toBe('192.168.1.50');
    expect(parseHost('Cocina.local')).toBe('cocina.local');
    expect(parseHost('192.168.1.256')).toBeNull();
    expect(parseHost('192.168.1')).toBeNull();
    expect(parseHost('http://192.168.1.50')).toBeNull();
    expect(parseHost('192.168.1.50:9100')).toBeNull();
    expect(parseHost('')).toBeNull();
    expect(parseHost('a b')).toBeNull();
  });

  it('takes a port from 1 to 65535', () => {
    expect(parsePort('9100')).toBe(9100);
    expect(parsePort(' 515 ')).toBe(515);
    expect(parsePort('0')).toBeNull();
    expect(parsePort('65536')).toBeNull();
    expect(parsePort('91x0')).toBeNull();
    expect(parsePort('')).toBeNull();
  });
});

describe('the printers of this device', () => {
  it('keeps a printer and what is assigned to it across a restart', () => {
    const kv = memory();
    const store = createPrinterConfigStore(kv);
    store.savePrinter(KITCHEN);
    store.assignStation('st-1', 'p1');
    store.assignReceipts('p1');
    const again = createPrinterConfigStore(kv).getState();
    expect(again.printers).toEqual([KITCHEN]);
    expect(again.stations).toEqual({ 'st-1': 'p1' });
    expect(again.receipts).toBe('p1');
  });

  it('routes a station, the receipts and a printer by id', () => {
    const store = createPrinterConfigStore(memory());
    store.savePrinter(KITCHEN);
    store.assignStation('st-1', 'p1');
    store.assignReceipts('p1');
    const config = store.getState();
    expect(printerFor(config, { to: 'station', stationId: 'st-1' })?.id).toBe('p1');
    expect(printerFor(config, { to: 'station', stationId: 'st-2' })).toBeNull();
    expect(printerFor(config, { to: 'receipts' })?.id).toBe('p1');
    expect(printerFor(config, { to: 'printer', printerId: 'p1' })?.name).toBe('Cocina');
  });

  it('removing a printer leaves its stations and the receipts without one', () => {
    const store = createPrinterConfigStore(memory());
    store.savePrinter(KITCHEN);
    store.assignStation('st-1', 'p1');
    store.assignReceipts('p1');
    store.removePrinter('p1');
    expect(store.getState()).toMatchObject({ printers: [], stations: {}, receipts: null });
  });

  it('assigning to a printer that does not exist leaves the station without one', () => {
    const store = createPrinterConfigStore(memory());
    store.savePrinter(KITCHEN);
    store.assignStation('st-1', 'p1');
    store.assignStation('st-1', 'gone');
    expect(store.getState().stations).toEqual({});
  });

  it('tells its listeners when something changed', () => {
    const store = createPrinterConfigStore(memory());
    let calls = 0;
    const stop = store.subscribe(() => {
      calls += 1;
    });
    store.savePrinter(KITCHEN);
    stop();
    store.removePrinter('p1');
    expect(calls).toBe(1);
  });
});

describe('reading what was stored, trusting none of it', () => {
  it('falls back to nothing configured for text that is not a config', () => {
    expect(parseConfig(null)).toEqual(EMPTY_CONFIG);
    expect(parseConfig('{nope')).toEqual(EMPTY_CONFIG);
    expect(parseConfig('[]')).toEqual(EMPTY_CONFIG);
    expect(parseConfig(JSON.stringify({ version: 99, printers: [KITCHEN] }))).toEqual(EMPTY_CONFIG);
  });

  it('drops a printer with an address or a model it does not understand, keeps the rest', () => {
    const raw = JSON.stringify({
      version: 1,
      printers: [
        KITCHEN,
        { ...KITCHEN, id: 'p2', host: 'http://evil' },
        { ...KITCHEN, id: 'p3', settings: { model: 'laser', paper: 80 } },
        { ...KITCHEN, id: 'p4', port: 70000 },
        { ...KITCHEN, id: 'p5', settings: { model: 'epson', paper: 70 } },
      ],
      stations: { 'st-1': 'p1', 'st-2': 'p2' },
      receipts: 'p3',
    });
    const config = parseConfig(raw);
    expect(config.printers.map((printer) => printer.id)).toEqual(['p1']);
    expect(config.stations).toEqual({ 'st-1': 'p1' });
    expect(config.receipts).toBeNull();
  });
});
