import { text, type Ticket } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BROWSER_PRINT,
  parseBrowserPrint,
  type BrowserPrintSettings,
} from './browserConfig';
import { createBrowserDriver, PRINT_ROOT_ID, PRINTING_CLASS, printsHere } from './browserPrint';
import type { PrintJob } from './queue';
import { createRoutingDriver } from './routing';
import { EMPTY_CONFIG } from './config';

/** A page with just enough of a document for the driver. */
function fakeDoc() {
  interface Node {
    id?: string;
    className?: string;
    textContent?: string;
    dataset: Record<string, string>;
    style: Record<string, string>;
    children: Node[];
    appendChild(n: Node): void;
    remove(): void;
    parent?: Node;
  }
  const make = (): Node => {
    const node: Node = {
      dataset: {},
      style: {},
      children: [],
      appendChild(n) {
        n.parent = node;
        node.children.push(n);
      },
      remove() {
        if (node.parent) node.parent.children = node.parent.children.filter((c) => c !== node);
      },
    };
    return node;
  };
  const body = make();
  const classes = new Set<string>();
  Object.assign(body, {
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      contains: (name: string) => classes.has(name),
    },
  });
  const doc = {
    body,
    createElement: make,
    getElementById: (id: string) => body.children.find((c) => c.id === id) ?? null,
  };
  return { doc: doc as unknown as Document, body };
}

const ticket: Ticket = {
  kind: 'kitchen',
  title: 'Comanda',
  copyLabel: 'COPIA',
  blocks: [text('2 x Taco al pastor')],
};
const job = (over: Partial<PrintJob> = {}): PrintJob => ({
  id: 'j1',
  stationId: 'st-kitchen',
  stationName: 'Cocina',
  ticket,
  ...over,
});
const on: BrowserPrintSettings = { ...DEFAULT_BROWSER_PRINT, enabled: true };

/** One entry per `print()` call; the tickets of one call (its pages) are joined with " // ". */
function setup(settings: BrowserPrintSettings) {
  const { doc, body } = fakeDoc();
  const printed: string[] = [];
  // The window of the combining: it ends when a test says so, never by itself.
  const windows: (() => void)[] = [];
  const driver = createBrowserDriver({
    settings: () => settings,
    doc: () => doc,
    print: () => {
      const root = body.children.find((c) => c.id === PRINT_ROOT_ID);
      const marked = (
        body as unknown as { classList: { contains: (n: string) => boolean } }
      ).classList.contains(PRINTING_CLASS);
      printed.push(
        (marked ? '' : 'NO CLASS ') +
          (root?.children
            .map((page) => page.children.map((c) => c.textContent).join('|'))
            .join(' // ') ?? 'no root'),
      );
    },
    wait: () =>
      new Promise<void>((resolve) => {
        windows.push(resolve);
      }),
  });
  return { driver, printed, body, windows };
}

const barTicket: Ticket = {
  kind: 'kitchen',
  title: 'Comanda',
  copyLabel: 'COPIA',
  blocks: [text('1 x Cerveza')],
};

describe('browser print driver', () => {
  it('prints the ticket on the page and takes it away again', async () => {
    const { driver, printed, body } = setup(on);
    expect(await driver.print(job())).toEqual({ ok: true });
    await driver.flush();
    // The print rules are on the body while the page prints, and gone after (TM-1406: the table
    // QR sheet prints with its own rules).
    expect(printed).toEqual(['2 x Taco al pastor']);
    expect(body.children).toHaveLength(0);
    expect(
      (body as unknown as { classList: { contains: (n: string) => boolean } }).classList.contains(
        PRINTING_CLASS,
      ),
    ).toBe(false);
  });

  it('prints a job id once', async () => {
    const { driver, printed } = setup(on);
    await driver.print(job());
    await driver.print(job());
    await driver.flush();
    await driver.print(job());
    await driver.flush();
    expect(printed).toHaveLength(1);
  });

  it('prints the stations of one send as one print job, a page each (#1428)', async () => {
    const { driver, printed } = setup(on);
    // Each station is asked for after the one before answered, as the send does it.
    expect(await driver.print(job())).toEqual({ ok: true });
    expect(await driver.print(job({ id: 'j2', stationId: 'st-bar', ticket: barTicket }))).toEqual({
      ok: true,
    });
    expect(printed).toEqual([]);
    await driver.flush();
    expect(printed).toEqual(['2 x Taco al pastor // 1 x Cerveza']);
  });

  it('prints by itself when the window ends and nobody asked for more', async () => {
    const { driver, printed, windows } = setup(on);
    await driver.print(job());
    await driver.print(job({ id: 'j2', stationId: 'st-bar', ticket: barTicket }));
    // The first arrival's window ends while the second is held: it does not print yet.
    windows[0]?.();
    await Promise.resolve();
    expect(printed).toEqual([]);
    windows[1]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(printed).toEqual(['2 x Taco al pastor // 1 x Cerveza']);
  });

  it('the bill goes at once, after the comandas that wait', async () => {
    const { driver, printed } = setup(on);
    await driver.print(job());
    const bill = job({ id: 'b1', stationId: 'cashier', document: 'bill', ticket: barTicket });
    expect(await driver.print(bill)).toEqual({ ok: true });
    expect(printed).toEqual(['2 x Taco al pastor // 1 x Cerveza']);
  });

  it('does not print a station this computer skips, nor anything when off', async () => {
    const skip = setup({ ...on, skipStations: ['st-kitchen'] });
    expect(await skip.driver.print(job())).toEqual({ ok: false, reason: 'no_printer' });
    const off = setup(DEFAULT_BROWSER_PRINT);
    expect(await off.driver.print(job())).toEqual({ ok: false, reason: 'no_printer' });
    expect(skip.printed.length + off.printed.length).toBe(0);
  });

  it('the bill follows its own setting', () => {
    const bill = job({ stationId: 'cashier', document: 'bill' });
    expect(printsHere(on, bill)).toBe(true);
    expect(printsHere({ ...on, bill: false }, bill)).toBe(false);
  });
});

describe('browser print setting', () => {
  it('reads what was saved and falls back to the default on nonsense', () => {
    expect(parseBrowserPrint(null)).toEqual(DEFAULT_BROWSER_PRINT);
    expect(parseBrowserPrint('{nope')).toEqual(DEFAULT_BROWSER_PRINT);
    expect(parseBrowserPrint(JSON.stringify({ version: 2, enabled: true }))).toEqual(
      DEFAULT_BROWSER_PRINT,
    );
    expect(
      parseBrowserPrint(
        JSON.stringify({ version: 1, enabled: true, bill: false, skipStations: ['a', 3] }),
      ),
    ).toEqual({ enabled: true, silent: false, bill: false, skipStations: ['a'] });
  });
});

describe('routing with the browser', () => {
  const never = () => Promise.resolve({ ok: true as const });
  it('uses the browser only when nothing else can print', async () => {
    const calls: string[] = [];
    const browser = {
      print: (j: PrintJob) => {
        calls.push(j.id);
        return never();
      },
    };
    const routing = createRoutingDriver({
      config: () => EMPTY_CONFIG,
      transport: () => null,
      browser: () => browser,
    });
    expect(await routing.print(job())).toEqual({ ok: true });
    expect(calls).toEqual(['j1']);
    const withShell = createRoutingDriver({
      config: () => EMPTY_CONFIG,
      transport: () => null,
      fallback: () => ({ print: () => Promise.resolve({ ok: false, reason: 'paper_out' }) }),
      browser: () => browser,
    });
    expect(await withShell.print(job({ id: 'j2' }))).toEqual({ ok: false, reason: 'paper_out' });
    expect(calls).toEqual(['j1']);
  });
});
