import type { Role } from '@tamal/api-client';
import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, navigation } from '../fixtures';

/**
 * The installed app, in a browser test.
 *
 * A browser cannot reach a printer, so the printers screen has two lives: what it says in a
 * browser, and what it does inside a shell. To test the second, these helpers put the object
 * the desktop shell injects (`__TAURI_INTERNALS__`) into the page before the app starts. The
 * app then believes it is the desktop app and runs its real code for it (`platform/shells/
 * tauri.ts`: the same commands, the same arguments), and a fake native side written here
 * plays the printers: it answers the status questions, confirms jobs, keeps what was printed,
 * and misbehaves when a test tells it to.
 */

export type FakePrinterMode =
  /** Answers status and confirms every job. */
  | 'ok'
  /** Nothing at that address: the connection times out. */
  | 'off'
  /** Takes jobs and never answers anything. */
  | 'silent'
  | 'paperOut'
  | 'coverOpen'
  /** Takes the first bytes of a job and hangs up. */
  | 'hangUp';

export interface FakePrinterSeed {
  /** "192.168.1.50:9100" */
  address: string;
  mode: FakePrinterMode;
}

declare global {
  interface Window {
    __fakePrinters: Record<string, { mode: FakePrinterMode; jobs: number[][] }>;
    __printCalls: number;
  }
}

/** Makes the page a desktop shell with these printers on its network. Call before `goto`. */
export async function fakeDesktopShell(page: Page, printers: FakePrinterSeed[]): Promise<void> {
  await page.addInitScript((seeds) => {
    const fakes: Window['__fakePrinters'] = {};
    for (const seed of seeds) fakes[seed.address] = { mode: seed.mode, jobs: [] };
    window.__fakePrinters = fakes;

    interface Connection {
      address: string;
      inbox: number[];
      job: number[];
    }
    const connections = new Map<number, Connection>();
    let nextId = 1;
    // The native side answers a failure with a code and a message (connection.rs).
    const fail = (code: string, message: string) =>
      Promise.reject(Object.assign(new Error(message), { code }));
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    /** One byte, `0xx1xx10`: the answer to DLE EOT n. */
    const realtime = (mode: FakePrinterMode, n: number): number => {
      const stopped = mode === 'paperOut' || mode === 'coverOpen';
      let byte = 0x12;
      if (n === 1 && stopped) byte |= 0x08;
      if (n === 2) byte |= (mode === 'coverOpen' ? 0x04 : 0) | (mode === 'paperOut' ? 0x20 : 0);
      if (n === 4 && mode === 'paperOut') byte |= 0x6c;
      return byte;
    };

    const commands: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
      async printer_open({ host, port }) {
        const address = `${String(host)}:${String(port)}`;
        const fake = fakes[address];
        await sleep(20);
        if (fake === undefined || fake.mode === 'off') {
          return fail('TIMEOUT', 'No answer from the printer in time.');
        }
        const id = nextId++;
        connections.set(id, { address, inbox: [], job: [] });
        return id;
      },
      async printer_write({ id, data }) {
        const connection = connections.get(id as number);
        const fake = connection && fakes[connection.address];
        if (!connection || !fake) return fail('CLOSED', 'this connection is not open');
        const bytes = data as number[];
        for (let i = 0; i < bytes.length; i++) {
          const [a, b, c] = bytes.slice(i, i + 3);
          if (a === 0x10 && b === 0x04 && c !== undefined) {
            if (fake.mode !== 'silent') connection.inbox.push(realtime(fake.mode, c));
            i += 2;
          } else if (a === 0x1d && b === 0x72 && c === 1) {
            if (fake.mode === 'ok') connection.inbox.push(0x00);
            i += 2;
          } else {
            connection.job.push(a ?? 0);
            if (fake.mode === 'hangUp' && connection.job.length === 24) {
              fake.jobs.push(connection.job);
              connections.delete(id as number);
              return fail('CLOSED', 'the printer closed the connection');
            }
          }
        }
        return bytes.length;
      },
      async printer_read({ id, maxBytes, timeoutMs }) {
        const connection = connections.get(id as number);
        if (!connection) return fail('CLOSED', 'this connection is not open');
        if (connection.inbox.length === 0) await sleep(Math.min(Number(timeoutMs), 25));
        return connection.inbox.splice(0, Number(maxBytes));
      },
      printer_close({ id }) {
        const connection = connections.get(id as number);
        connections.delete(id as number);
        if (connection && connection.job.length > 0)
          fakes[connection.address]?.jobs.push(connection.job);
        return Promise.resolve(null);
      },
      // The system's credential store (#141), played by the page's own storage: the demo
      // sign-in keeps its role there, and it must survive a reload like the real one.
      secret_get: ({ key }) =>
        Promise.resolve(localStorage.getItem(`fake-credential-store.${String(key)}`)),
      secret_set({ key, value }) {
        localStorage.setItem(`fake-credential-store.${String(key)}`, String(value));
        return Promise.resolve(null);
      },
      secret_remove({ key }) {
        localStorage.removeItem(`fake-credential-store.${String(key)}`);
        return Promise.resolve(null);
      },
    };

    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke(command: string, args: Record<string, unknown> = {}) {
          const run = commands[command];
          return run ? run(args) : fail('FAILED', `unknown command ${command}`);
        },
      },
    });
  }, printers);
}

/** Replaces the system's print dialog, which a test cannot click, by a counter. */
export async function stubSystemPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__printCalls = 0;
    window.print = () => {
      window.__printCalls += 1;
      // The dialog closes: the page hears it as it would after a real one.
      setTimeout(() => window.dispatchEvent(new Event('afterprint')), 50);
    };
  });
}

export const setPrinterMode = (page: Page, address: string, mode: FakePrinterMode) =>
  page.evaluate(
    ([key, next]) => {
      const fake = window.__fakePrinters[key];
      if (fake) fake.mode = next;
    },
    [address, mode] as const,
  );

/** What reached a printer's paper: one text per job, read as the printer's code page (PC850). */
export async function paperOf(page: Page, address: string): Promise<string[]> {
  const jobs = await page.evaluate((key) => window.__fakePrinters[key]?.jobs ?? [], address);
  // The Spanish letters at their PC850 positions; everything else is ASCII.
  const high: Record<number, string> = {
    0xa0: 'á',
    0x82: 'é',
    0xa1: 'í',
    0xa2: 'ó',
    0xa3: 'ú',
    0xa4: 'ñ',
    0x81: 'ü',
    0xb5: 'Á',
    0x90: 'É',
    0xd6: 'Í',
    0xe0: 'Ó',
    0xe9: 'Ú',
    0xa5: 'Ñ',
    0x9a: 'Ü',
    0xa8: '¿',
    0xad: '¡',
    0xfa: '·',
  };
  return jobs.map((job) =>
    job.map((byte) => high[byte] ?? (byte < 0x80 ? String.fromCharCode(byte) : '?')).join(''),
  );
}

/** Inside a shell the route goes after `#`: the page is a local file with no server behind it. */
export const shellPath = (path: string) => `/#${path}`;

/** Signs in inside the fake shell and opens the printers screen. */
export async function openPrinters(page: Page, role: Role = 'owner'): Promise<void> {
  await page.goto(shellPath('/entrar'));
  await page.getByRole('button', { name: new RegExp(`^${es.roles[role]}`) }).click();
  await expect(navigation(page)).toBeVisible();
  await page.goto(shellPath('/dispositivos/impresoras'));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/** The printers screen as a browser shows it: signed in, no shell. */
export async function openPrintersInBrowser(page: Page, role: Role = 'owner'): Promise<void> {
  await page.goto('/entrar');
  await page.getByRole('button', { name: new RegExp(`^${es.roles[role]}`) }).click();
  await expect(navigation(page)).toBeVisible();
  await page.goto('/dispositivos/impresoras');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

interface NewPrinter {
  name: string;
  host: string;
  port?: string;
  model?: string;
  paper?: 80 | 58;
}

/** Adds a printer through the form, as a person would. */
export async function addPrinter(page: Page, printer: NewPrinter): Promise<void> {
  await page.getByRole('button', { name: es.printers.add }).click();
  const dialog = page.getByRole('dialog', { name: es.printers.add });
  await dialog.getByLabel(es.printers.form.name).fill(printer.name);
  await dialog.getByLabel(es.printers.form.host).fill(printer.host);
  if (printer.port !== undefined) await dialog.getByLabel(es.printers.form.port).fill(printer.port);
  if (printer.model !== undefined) {
    await dialog.getByLabel(es.printers.form.model).selectOption({ label: printer.model });
  }
  if (printer.paper === 58) {
    await dialog.getByRole('button', { name: es.printers.form.paper58 }).click();
  }
  await dialog.getByRole('button', { name: es.printers.form.save }).click();
  await expect(dialog).toBeHidden();
}

/** The card of one printer in the list. */
export const printerCard = (page: Page, name: string) =>
  page.getByRole('listitem', { name, exact: true });
