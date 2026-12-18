import { testTicket } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import type { PrintingConfig } from './config';
import type { PrintJob } from './queue';
import { createRoutingDriver, sendTestPage } from './routing';
import { createFakeTransport } from './transport.testing';

const config: PrintingConfig = {
  printers: [
    {
      id: 'p-kitchen',
      name: 'Cocina',
      host: '192.168.1.50',
      port: 9100,
      settings: { model: 'epson', paper: 80 },
    },
    {
      id: 'p-bar',
      name: 'Barra',
      host: '192.168.1.51',
      port: 9100,
      settings: { model: 'generic', paper: 58 },
    },
  ],
  stations: { 'st-kitchen': 'p-kitchen' },
  receipts: 'p-bar',
};

const ticket = testTicket({
  printerName: 'Prueba',
  settings: 'Epson',
  columns: 42,
  printedAt: '2026-12-14T18:00:00Z',
  timeZone: 'America/Mexico_City',
});

const job = (patch: Partial<PrintJob> = {}): PrintJob => ({
  id: 'job-1',
  stationId: 'st-kitchen',
  stationName: 'Cocina',
  ticket,
  ...patch,
});

function driverWith(transport = createFakeTransport(), setup: PrintingConfig = config) {
  return {
    transport,
    driver: createRoutingDriver({ config: () => setup, transport: () => transport }),
  };
}

describe('the routing driver', () => {
  it("sends a station's ticket to the printer assigned to it, in that printer's bytes", async () => {
    const { driver, transport } = driverWith();
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({ host: '192.168.1.50', port: 9100, jobId: 'job-1' });
    expect(transport.sent[0]?.bytes.length).toBeGreaterThan(50);
  });

  it('sends a job that names a printer (#1038) there, and says no_printer for one it does not know', async () => {
    const { driver, transport } = driverWith();
    expect(await driver.print(job({ id: 'x', printerId: 'p-bar' }))).toEqual({ ok: true });
    expect(transport.sent[0]).toMatchObject({ host: '192.168.1.51', jobId: 'x' });
    expect(await driver.print(job({ id: 'y', printerId: 'gone' }))).toEqual({
      ok: false,
      reason: 'no_printer',
    });
    expect(transport.sent).toHaveLength(1);
  });

  it('sends the bill and the receipt to the receipts printer, whatever the station', async () => {
    const { driver, transport } = driverWith();
    await driver.print(job({ id: 'b', stationId: 'cashier', document: 'bill' }));
    await driver.print(job({ id: 'r', stationId: 'cashier', document: 'receipt' }));
    await driver.print(job({ id: 'c', stationId: 'cashier', document: 'report' }));
    expect(transport.sent.map((each) => each.host)).toEqual([
      '192.168.1.51',
      '192.168.1.51',
      '192.168.1.51',
    ]);
  });

  it('says no_printer for a station nobody assigned a printer to, and sends nothing', async () => {
    const { driver, transport } = driverWith();
    expect(await driver.print(job({ stationId: 'st-bar' }))).toEqual({
      ok: false,
      reason: 'no_printer',
    });
    expect(transport.sent).toHaveLength(0);
  });

  it('hands the job to the legacy shell driver when this device has no printer set up', async () => {
    const seen: string[] = [];
    const driver = createRoutingDriver({
      config: () => ({ printers: [], stations: {}, receipts: null }),
      transport: () => null,
      fallback: () => ({
        print: (each) => {
          seen.push(each.id);
          return Promise.resolve({ ok: true });
        },
      }),
    });
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(seen).toEqual(['job-1']);
  });

  it('says no_printer when a printer is set up but this app has no way to reach it', async () => {
    const driver = createRoutingDriver({ config: () => config, transport: () => null });
    expect(await driver.print(job())).toEqual({ ok: false, reason: 'no_printer' });
  });

  it('prints a job id once: a repeat answers ok and sends nothing (no second drawer pulse)', async () => {
    const { driver, transport } = driverWith();
    await driver.print(job());
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(transport.sent).toHaveLength(1);
  });

  it('does not remember a job that failed: the retry goes out', async () => {
    const transport = createFakeTransport();
    const { driver } = driverWith(transport);
    transport.next = [{ ok: false, reason: 'offline' }];
    expect(await driver.print(job())).toEqual({ ok: false, reason: 'offline' });
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(transport.sent).toHaveLength(1);
  });

  it('turns a transport that throws into a printer that did not answer', async () => {
    const driver = createRoutingDriver({
      config: () => config,
      transport: () => ({ send: () => Promise.reject(new Error('boom')) }),
    });
    expect(await driver.print(job())).toEqual({ ok: false, reason: 'offline' });
  });

  it('lays the ticket out for the paper of the printer it goes to', async () => {
    const { driver, transport } = driverWith();
    await driver.print(job({ id: 'wide' }));
    await driver.print(job({ id: 'narrow', stationId: 'cashier', document: 'receipt' }));
    const [wide, narrow] = transport.sent;
    expect(wide?.bytes.length).not.toBe(narrow?.bytes.length);
  });
});

describe('#1073: is the bill printer ready', () => {
  it('asks the transport about the receipts printer and sends nothing', async () => {
    const asked: { host: string; port: number }[] = [];
    const transport = Object.assign(createFakeTransport(), {
      check: (request: { host: string; port: number }) => {
        asked.push(request);
        return Promise.resolve({ ok: false, reason: 'offline' } as const);
      },
    });
    const driver = createRoutingDriver({ config: () => config, transport: () => transport });
    expect(await driver.ready?.()).toEqual({ ok: false, reason: 'offline' });
    expect(asked).toEqual([{ host: '192.168.1.51', port: 9100 }]);
    expect(transport.sent).toEqual([]);
  });

  it('is ready when the shell cannot tell, and not ready with no printer or no transport', async () => {
    const plain = createRoutingDriver({
      config: () => config,
      transport: () => createFakeTransport(),
    });
    expect(await plain.ready?.()).toEqual({ ok: true });
    const none = createRoutingDriver({ config: () => config, transport: () => null });
    expect(await none.ready?.()).toEqual({ ok: false, reason: 'no_printer' });
    const bare = createRoutingDriver({
      config: () => ({ printers: [], stations: {}, receipts: null }),
      transport: () => null,
    });
    expect(await bare.ready?.()).toEqual({ ok: false, reason: 'no_printer' });
  });

  it('with no printer set up here, asks the shell’s own driver', async () => {
    const shell = {
      print: () => Promise.resolve({ ok: true } as const),
      ready: () => Promise.resolve({ ok: false, reason: 'cover_open' } as const),
    };
    const driver = createRoutingDriver({
      config: () => ({ printers: [], stations: {}, receipts: null }),
      transport: () => null,
      fallback: () => shell,
    });
    expect(await driver.ready?.()).toEqual({ ok: false, reason: 'cover_open' });
  });
});

describe('the test print', () => {
  it('prints the test page on that printer, with the ruler as long as its columns', async () => {
    const transport = createFakeTransport();
    const printer = config.printers[0];
    if (printer === undefined) throw new Error('fixture');
    const outcome = await sendTestPage(printer, transport, {
      now: '2026-12-14T18:00:00Z',
      timeZone: 'America/Mexico_City',
    });
    expect(outcome).toEqual({ ok: true });
    expect(transport.sent[0]?.host).toBe('192.168.1.50');
    const text = new TextDecoder('latin1').decode(transport.sent[0]?.bytes);
    expect(text).toContain('123456789012345678901234567890123456789012');
    expect(text).not.toContain('1234567890123456789012345678901234567890123');
  });

  it('every test print is a new job, so asking twice prints twice', async () => {
    const transport = createFakeTransport();
    const printer = config.printers[0];
    if (printer === undefined) throw new Error('fixture');
    const opts = { now: '2026-12-14T18:00:00Z', timeZone: 'America/Mexico_City' };
    await sendTestPage(printer, transport, opts);
    await sendTestPage(printer, transport, opts);
    expect(transport.sent).toHaveLength(2);
    expect(transport.sent[0]?.jobId).not.toBe(transport.sent[1]?.jobId);
  });

  it('says why when the printer does not answer', async () => {
    const transport = createFakeTransport();
    transport.next = [{ ok: false, reason: 'paper_out' }];
    const printer = config.printers[0];
    if (printer === undefined) throw new Error('fixture');
    const outcome = await sendTestPage(printer, transport, {
      now: '2026-12-14T18:00:00Z',
      timeZone: 'America/Mexico_City',
    });
    expect(outcome).toEqual({ ok: false, reason: 'paper_out' });
  });
});
