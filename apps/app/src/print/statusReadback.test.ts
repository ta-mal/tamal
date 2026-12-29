import type { PrinterStatus } from '@tamal/escpos';
import { testTicket } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { printFailureText } from '../modules/pos/useOrderActions';
import type { PrintingConfig } from './config';
import type { PrintJob } from './queue';
import { createRoutingDriver } from './routing';
import { outcomeOfStatus } from './statusOutcome';
import { createFakeTransport } from './transport.testing';

// #1972: the printer says how it is before a job, and the POS names why it did not print.

const config: PrintingConfig = {
  printers: [
    {
      id: 'p-kitchen',
      name: 'Cocina',
      host: '192.168.1.50',
      port: 9100,
      settings: { model: 'epson', paper: 80 },
    },
  ],
  stations: { 'st-kitchen': 'p-kitchen' },
  receipts: 'p-kitchen',
};

const job = (id = 'job-1'): PrintJob => ({
  id,
  stationId: 'st-kitchen',
  stationName: 'Cocina',
  ticket: testTicket({
    printerName: 'Prueba',
    settings: 'Epson',
    columns: 42,
    printedAt: '2026-12-14T18:00:00Z',
    timeZone: 'America/Mexico_City',
  }),
});

const OK: PrinterStatus = {
  online: true,
  coverOpen: false,
  paperOut: false,
  paperLow: false,
  fault: null,
};

// What the banner of a failed send says for each reason.
const banner = printFailureText;

describe('the printer status before a job', () => {
  const cases: { name: string; status: PrinterStatus; reason: string; says: string }[] = [
    {
      name: 'paper out',
      status: { ...OK, paperOut: true, online: false },
      reason: 'paper_out',
      says: 'se acabó el papel.',
    },
    {
      name: 'cover open',
      status: { ...OK, coverOpen: true, online: false },
      reason: 'cover_open',
      says: 'la tapa de la impresora está abierta.',
    },
    {
      name: 'offline',
      status: { ...OK, online: false },
      reason: 'offline',
      says: 'la impresora no responde.',
    },
  ];

  for (const c of cases) {
    it(`${c.name}: sends nothing and the banner says why`, async () => {
      const transport = createFakeTransport();
      transport.status = c.status;
      const driver = createRoutingDriver({ config: () => config, transport: () => transport });
      const outcome = await driver.print(job());
      expect(outcome).toEqual({ ok: false, reason: c.reason });
      expect(banner(c.reason)).toBe(c.says);
      expect(transport.sent).toHaveLength(0);
      // The same answer to "would you take a job now?".
      expect(await driver.ready?.()).toEqual({ ok: false, reason: c.reason });
    });
  }

  it('OK: the job goes out', async () => {
    const transport = createFakeTransport();
    const driver = createRoutingDriver({ config: () => config, transport: () => transport });
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(transport.sent).toHaveLength(1);
  });

  it('the printer coming back (paper put in) lets the same job print', async () => {
    const transport = createFakeTransport();
    transport.status = { ...OK, paperOut: true };
    const driver = createRoutingDriver({ config: () => config, transport: () => transport });
    expect(await driver.print(job())).toEqual({ ok: false, reason: 'paper_out' });
    transport.status = OK;
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(transport.sent).toHaveLength(1);
  });

  it('a printer that stays silent, or a read that fails, does not stop the job', async () => {
    const silent = createFakeTransport();
    silent.readStatus = () => Promise.resolve(null);
    const broken = createFakeTransport();
    broken.readStatus = () => Promise.reject(new Error('socket'));
    for (const transport of [silent, broken]) {
      const driver = createRoutingDriver({ config: () => config, transport: () => transport });
      expect(await driver.print(job())).toEqual({ ok: true });
      expect(transport.sent).toHaveLength(1);
    }
  });

  it('a fault of the printer is said as not answering', () => {
    expect(outcomeOfStatus({ ...OK, fault: 'cutter' })).toEqual({ ok: false, reason: 'offline' });
    expect(outcomeOfStatus(null)).toEqual({ ok: true });
  });
});
