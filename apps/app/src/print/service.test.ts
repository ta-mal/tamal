import { testTicket } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { forgetPrinting, printConfig, printQueue } from './service';

describe('a tablet that leaves its location', () => {
  it('keeps none of its printers, assignments or waiting tickets', () => {
    printConfig.savePrinter({
      id: 'p1',
      name: 'Cocina',
      host: '192.168.1.50',
      port: 9100,
      settings: { model: 'epson', paper: 80 },
    });
    printConfig.assignReceipts('p1');
    printQueue.submit({
      id: 'shift:s1:abc',
      stationId: 'cashier',
      stationName: 'Centro',
      document: 'report',
      ticket: testTicket({
        printerName: 'x',
        settings: 'y',
        columns: 42,
        printedAt: '2026-12-14T18:00:00Z',
        timeZone: 'America/Mexico_City',
      }),
    });
    expect(printQueue.jobs()).toHaveLength(1);
    forgetPrinting();
    expect(printQueue.jobs()).toEqual([]);
    expect(printConfig.getState()).toEqual({ printers: [], stations: {}, receipts: null });
  });
});
