import { describe, expect, it, vi } from 'vitest';
import { EMPTY_CONFIG, type PrinterConfig, type PrintingConfig } from './config';
import type { PrintJob, PrintQueue } from './queue';
import { followTickets, readTicketSource, ticketSource, trailOf } from './trail';

const printer = (id: string, name: string) => ({ id, name }) as PrinterConfig;
const CONFIG: PrintingConfig = {
  ...EMPTY_CONFIG,
  printers: [printer('p-kitchen', 'Cocina'), printer('p-bar', 'Barra'), printer('p-cash', 'Caja')],
  stations: { 'st-kitchen': 'p-kitchen' },
  receipts: 'p-cash',
};

const KITCHEN = ticketSource({
  orderId: 'order-1',
  staffId: 'staff-1',
  ticket: 'kitchen',
  stationId: 'st-kitchen',
  lineIds: ['line-1', 'line-2'],
});

function job(more: Partial<PrintJob>): PrintJob {
  return {
    id: 'job-1',
    ticket: {
      kind: 'kitchen',
      title: 'Comanda',
      blocks: [],
      openDrawer: false,
      cut: true,
      copyLabel: 'COPIA',
    },
    route: { to: 'station', stationId: 'st-kitchen' },
    printerId: 'p-kitchen',
    printerName: 'Cocina',
    state: 'printed',
    cause: null,
    attempts: 1,
    paperLow: false,
    createdAt: '2026-12-01T20:00:00Z',
    updatedAt: '2026-12-01T20:00:01Z',
    dedupeKey: null,
    source: KITCHEN,
    copyOf: null,
    ...more,
  };
}

describe('what a screen says about a ticket', () => {
  it('goes with the job as text and comes back whole', () => {
    expect(readTicketSource(KITCHEN)).toEqual({
      orderId: 'order-1',
      staffId: 'staff-1',
      ticket: 'kitchen',
      stationId: 'st-kitchen',
      lineIds: ['line-1', 'line-2'],
    });
    const receipt = ticketSource({ orderId: 'o', staffId: 's', ticket: 'receipt', checkId: 'c' });
    expect(receipt).toEqual({ orderId: 'o', staffId: 's', ticket: 'receipt', checkId: 'c' });
    expect(readTicketSource(receipt)).toEqual({
      orderId: 'o',
      staffId: 's',
      ticket: 'receipt',
      checkId: 'c',
    });
  });

  it('is nothing for a job that is not the ticket of an order', () => {
    expect(readTicketSource(null)).toBeNull();
    expect(readTicketSource({ orderId: 'o' })).toBeNull();
    expect(readTicketSource({ orderId: 'o', staffId: 's', ticket: 'drawer' })).toBeNull();
  });
});

describe('what a settled job means for its order', () => {
  it('nothing, when the ticket came out of its own printer', () => {
    expect(trailOf(job({}), [], CONFIG)).toBeNull();
    expect(trailOf(job({ state: 'sent' }), [], CONFIG)).toBeNull();
    // Discarded by a person, or not the ticket of an order.
    expect(trailOf(job({ state: 'cancelled' }), [], CONFIG)).toBeNull();
    expect(trailOf(job({ state: 'failed', source: null }), [], CONFIG)).toBeNull();
  });

  it('`print_failed` when it did not come out, or may have come out half, with why', () => {
    expect(trailOf(job({ state: 'failed', cause: 'paper_out' }), [], CONFIG)).toEqual({
      source: readTicketSource(KITCHEN),
      kind: 'print_failed',
      what: {
        ticket: 'kitchen',
        stationId: 'st-kitchen',
        lineIds: ['line-1', 'line-2'],
        checkId: null,
        printer: 'Cocina',
        reason: 'paper_out',
      },
    });
    const reasons = (['unreachable', 'timeout', 'interrupted', 'no_printer'] as const).map(
      (cause) => trailOf(job({ state: 'uncertain', cause }), [], CONFIG)?.what.reason,
    );
    expect(reasons).toEqual(['offline', 'timeout', 'interrupted', 'no_printer']);
  });

  it('`print_rerouted` when a person sent it to another printer, saying from which', () => {
    const rerouted = job({ printerId: 'p-bar', printerName: 'Barra' });
    expect(trailOf(rerouted, [], CONFIG)).toMatchObject({
      kind: 'print_rerouted',
      what: { printer: 'Barra', fromPrinter: 'Cocina' },
    });
    // A failed job printed again elsewhere is a new job: where it was first asked to go counts.
    const first = job({ id: 'job-0', state: 'failed' });
    const second = job({
      id: 'job-2',
      copyOf: 'job-0',
      route: { to: 'printer', printerId: 'p-bar' },
      printerId: 'p-bar',
      printerName: 'Barra',
    });
    expect(trailOf(second, [first, second], CONFIG)).toMatchObject({
      kind: 'print_rerouted',
      what: { printer: 'Barra', fromPrinter: 'Cocina' },
    });
  });

  it('`reprinted` when a copy was printed', () => {
    const copy = job({ id: 'job-2', copyOf: 'job-1', ticket: { ...job({}).ticket, copy: true } });
    expect(trailOf(copy, [job({}), copy], CONFIG)).toMatchObject({
      kind: 'reprinted',
      what: { ticket: 'kitchen', printer: 'Cocina' },
    });
  });
});

describe('following the queue', () => {
  it('writes each event on the order, in the name of who asked, and never fails printing', async () => {
    let settled: (job: PrintJob) => void = () => undefined;
    const queue = {
      getState: () => [],
      onSettled: (listener: (job: PrintJob) => void) => {
        settled = listener;
        return () => undefined;
      },
    } as unknown as PrintQueue;
    const record = vi.fn(() => Promise.reject(new Error('the order is no longer on the device')));
    followTickets(queue, () => CONFIG, record);

    settled(job({}));
    expect(record).not.toHaveBeenCalled();
    settled(job({ state: 'failed', cause: 'cover_open' }));
    expect(record).toHaveBeenCalledWith(
      'staff-1',
      'order-1',
      'print_failed',
      expect.objectContaining({ reason: 'cover_open', printer: 'Cocina' }),
    );
    // The rejection above is swallowed: nothing unhandled reaches the test runner.
    await Promise.resolve();
  });
});
