import { afterEach, describe, expect, it } from 'vitest';
import { type KeyValueStore, PrinterError, toPrinterError } from '../platform';
import { fromBase64, toBase64 } from '../platform/shells/capacitor';
import { webPrinter } from '../platform/shells/web';
import { es } from '../strings';
import { createToasts } from '../ui/toasts';
import type { PrinterConfig } from './config';
import type { DriverTimings } from './driver';
import { selfTestConversation } from './selfTest';
import { createPrinting, drawerTicket } from './service';
import { FakePrinter } from './testing/fakePrinter.testing';
import { nodeTransport } from './testing/nodeTransport.testing';

const FAST: DriverTimings = {
  connectMs: 1000,
  statusMs: 150,
  writeMs: 1000,
  confirmBaseMs: 300,
  confirmPerLineMs: 0,
  readSliceMs: 40,
  lingerMs: 60,
};

function memoryPrefs(): KeyValueStore {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  };
}

const printers: FakePrinter[] = [];
afterEach(async () => {
  await Promise.all(printers.splice(0).map((fake) => fake.stop()));
});

async function bench(transport = nodeTransport) {
  const fake = new FakePrinter();
  await fake.start();
  printers.push(fake);
  const toasts = createToasts();
  const prefs = memoryPrefs();
  const printing = createPrinting({
    platform: { printer: transport, prefs },
    toasts,
    timings: FAST,
  });
  const printer: PrinterConfig = {
    id: 'caja',
    name: 'Caja',
    target: fake.target,
    settings: { model: 'epson', paper: 80 },
  };
  printing.config.savePrinter(printer);
  printing.config.assignReceipts('caja');
  return { fake, toasts, prefs, printing, printer };
}

const latin1 = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? []).toString('latin1');

describe('printing, as the app uses it', () => {
  it('prints the test page of a printer, with its own settings on it', async () => {
    const { printing, printer, fake } = await bench();
    const job = printing.testPrint(printer, new Date('2026-12-01T19:42:00Z'));
    const settled = await printing.queue.whenSettled(job.id);

    expect(settled.state).toBe('printed');
    expect(settled.ticket.title).toBe('Prueba de impresión · Caja');
    const paper = latin1(fake.jobs[0]);
    expect(paper).toContain('Epson');
    expect(paper).toContain('80 mm');
    expect(paper).toContain('42 columnas');
    // The ruler of an Epson on 80 mm paper: 42 characters.
    expect(paper).toContain(`${'1234567890'.repeat(4)}12\n`);
  });

  it('opens the drawer of the receipts printer without printing or cutting', async () => {
    const { printing, fake } = await bench();
    const settled = await printing.queue.whenSettled(printing.openDrawer().id);

    expect(settled.state).toBe('printed');
    // ESC @, ESC R 0, ESC t 2, ESC p 0 25 250. Nothing else.
    expect([...(fake.jobs[0] ?? [])]).toEqual([
      0x1b, 0x40, 0x1b, 0x52, 0x00, 0x1b, 0x74, 0x02, 0x1b, 0x70, 0, 25, 250,
    ]);
    // There is nothing on paper to print again.
    expect(printing.queue.reprint(settled.id)).toBeNull();
    expect(drawerTicket().cut).toBe(false);
  });

  it('says out loud that a ticket did not print, and offers to show it', async () => {
    const { printing, printer, fake, toasts } = await bench();
    await fake.stop();
    const job = printing.testPrint(printer);
    await printing.queue.whenSettled(job.id);

    const toast = toasts.getState();
    expect(toast).toMatchObject({
      tone: 'error',
      text: es.printing.toast('Prueba de impresión · Caja'),
    });
    expect(printing.panel.getState()).toBe(false);
    toast?.action?.run();
    expect(printing.panel.getState()).toBe(true);
  });

  it('says nothing over the list while the person is already looking at it', async () => {
    const { printing, printer, fake, toasts } = await bench();
    await fake.stop();
    printing.panel.open();
    await printing.queue.whenSettled(printing.testPrint(printer).id);
    expect(toasts.getState()).toBeNull();
  });

  it('says a ticket may be half printed in its own words', async () => {
    const { printing, printer, fake, toasts } = await bench();
    fake.failNextJob('hangUp', 10);
    await printing.queue.whenSettled(printing.testPrint(printer).id);
    expect(toasts.getState()?.text).toBe(es.printing.toastUncertain('Prueba de impresión · Caja'));
  });

  it('carries the jobs of the last run of the app into this one', async () => {
    const first = await bench();
    await first.fake.stop();
    const job = first.printing.testPrint(first.printer);
    await first.printing.queue.whenSettled(job.id);

    const again = createPrinting({
      platform: { printer: nodeTransport, prefs: first.prefs },
      toasts: createToasts(),
      timings: FAST,
    });
    expect(again.queue.getState()).toEqual([]);
    again.start();
    expect(again.queue.getState()).toMatchObject([
      { id: job.id, state: 'failed', cause: 'refused' },
    ]);
    expect(again.config.getState().receipts).toBe('caja');
  });

  it('cannot print in a browser, and says so as a job that failed', async () => {
    const { printing, printer } = await bench(webPrinter);
    expect(printing.isAvailable).toBe(false);
    expect(printing.testPrint(printer)).toMatchObject({ state: 'failed', cause: 'unavailable' });
  });

  it('has words for every cause and every state a job can be in', () => {
    // The types already demand it; this keeps a text from being left empty.
    for (const value of [
      ...Object.values(es.printing.causes),
      ...Object.values(es.printing.states),
    ]) {
      expect(value.trim()).not.toBe('');
    }
  });
});

describe('the self-test of the conversation with a printer', () => {
  it('hears the printer and prints what it concluded', async () => {
    const { fake } = await bench();
    const verdict = await selfTestConversation(nodeTransport, fake.target);

    expect(verdict).toBe('CONVERSACION: printed');
    for (let i = 0; i < 50 && fake.jobs.length < 2; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(latin1(fake.jobs[0])).toContain('AUTOPRUEBA');
    expect(latin1(fake.jobs[1])).toContain('CONVERSACION: printed');
  });

  it('says so when the printer never answers', async () => {
    const { fake } = await bench();
    fake.answersStatus = false;
    fake.confirms = false;
    expect(await selfTestConversation(nodeTransport, fake.target)).toBe('CONVERSACION: sent');
  });
});

describe('what the native side of a shell rejects with', () => {
  it('reads the code Swift, Java and Rust agree on', () => {
    expect(toPrinterError({ code: 'REFUSED', message: 'no' })).toMatchObject({
      code: 'refused',
      message: 'no',
    });
    expect(toPrinterError(Object.assign(new Error('late'), { code: 'TIMEOUT' })).code).toBe(
      'timeout',
    );
    expect(toPrinterError({ code: 'UNREACHABLE', message: 'x' }).code).toBe('unreachable');
    expect(toPrinterError({ code: 'CLOSED', message: 'x' }).code).toBe('closed');
    expect(toPrinterError({ code: 'INVALID_PORT', message: 'x' }).code).toBe('invalid');
  });

  it('calls anything else a failure, and keeps what it was told', () => {
    expect(toPrinterError('boom')).toMatchObject({ code: 'failed', message: 'boom' });
    expect(toPrinterError({ code: 'WHATEVER' }).code).toBe('failed');
    expect(toPrinterError(null).code).toBe('failed');
    const known = new PrinterError('closed', 'gone');
    expect(toPrinterError(known)).toBe(known);
  });

  it('carries every byte value both ways across the Capacitor bridge', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    expect(fromBase64('')).toEqual(new Uint8Array());
  });
});
