import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, navigation, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  addPrinter,
  fakeDesktopShell,
  openPrinters,
  openPrintersInBrowser,
  paperOf,
  printerCard,
  setPrinterMode,
  shellPath,
  stubSystemPrint,
} from './shell';

/**
 * The printers screen (`/dispositivos/impresoras`) and the print queue as a person meets
 * them: in the installed app (a fake shell plays the native side and the printers, see
 * `shell.ts`) and in a browser, which cannot reach a printer and says so.
 */

const KITCHEN = '192.168.1.50:9100';
const BAR = '192.168.1.51:9100';

const jobsSheet = (page: Page) => page.getByRole('dialog', { name: es.printing.sheetTitle });
const toast = (page: Page) => page.locator('.toast');

test.describe('in the installed app', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('a new device starts with no printers and says how to find the address', async ({
    page,
  }) => {
    await fakeDesktopShell(page, []);
    await openPrinters(page);

    await expect(page.getByRole('heading', { name: es.printers.emptyTitle })).toBeVisible();
    await expect(page.getByText(/FEED/)).toBeVisible();
    await expect(page.getByRole('button', { name: es.printers.add })).toBeVisible();
  });

  test('the form refuses what is not an address, in words, and keeps what was typed', async ({
    page,
  }) => {
    await fakeDesktopShell(page, []);
    await openPrinters(page);
    await page.getByRole('button', { name: es.printers.add }).click();
    const dialog = page.getByRole('dialog', { name: es.printers.add });

    // Nothing is called wrong before the person has tried to save.
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByLabel(es.printers.form.host).fill('http://192.168.1.500');
    await dialog.getByLabel(es.printers.form.port).fill('99999');
    await dialog.getByRole('button', { name: es.printers.form.save }).click();

    await expect(dialog.getByText(es.printers.form.nameRequired)).toBeVisible();
    await expect(dialog.getByText(es.printers.form.hostInvalid)).toBeVisible();
    await expect(dialog.getByText(es.printers.form.portInvalid)).toBeVisible();
    await expect(dialog.getByLabel(es.printers.form.host)).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByLabel(es.printers.form.host)).toHaveValue('http://192.168.1.500');

    await dialog.getByLabel(es.printers.form.name).fill('Cocina');
    await dialog.getByLabel(es.printers.form.host).fill(' 192.168.1.50 ');
    await dialog.getByLabel(es.printers.form.port).fill('9100');
    await dialog.getByRole('button', { name: es.printers.form.save }).click();
    await expect(dialog).toBeHidden();
    await expect(printerCard(page, 'Cocina')).toContainText('192.168.1.50');
  });

  test('add a printer, see that it answers, print a test: the bytes reach the printer', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });

    const card = printerCard(page, 'Cocina');
    await expect(card).toContainText('Epson · 80 mm · 42 columnas');
    // The screen looked at the printer by itself.
    await expect(card.getByText(es.printers.health.ready, { exact: true })).toBeVisible();

    await card.getByRole('button', { name: es.printers.test }).click();
    await expect(card.getByText(es.printing.states.printed, { exact: true })).toBeVisible();

    const [paper] = await paperOf(page, KITCHEN);
    expect(paper).toContain('PRUEBA DE IMPRESIÓN');
    expect(paper).toContain('Acentos: á é í ó ú ü ñ Á É Í Ó Ú Ü Ñ ¿? ¡!');
    // The ruler is as long as the paper is wide: 42 columns on this printer.
    expect(paper).toContain('123456789012345678901234567890123456789012\n');
    expect(await paperOf(page, KITCHEN)).toHaveLength(1);
  });

  test('a second printer cannot take the address of the first', async ({ page }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });

    await page.getByRole('button', { name: es.printers.add }).click();
    const dialog = page.getByRole('dialog', { name: es.printers.add });
    await dialog.getByLabel(es.printers.form.name).fill('Barra');
    await dialog.getByLabel(es.printers.form.host).fill('192.168.1.50');
    await dialog.getByRole('button', { name: es.printers.form.save }).click();
    await expect(dialog.getByText(es.printers.form.hostTaken('Cocina'))).toBeVisible();
  });

  test('stations and receipts are assigned to printers, and the device remembers', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [
      { address: KITCHEN, mode: 'ok' },
      { address: BAR, mode: 'ok' },
    ]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    await addPrinter(page, { name: 'Caja', host: '192.168.1.51', paper: 58 });

    // The stations are the demo restaurant's, from the API.
    const routes = page.getByRole('region', { name: es.printers.routes.title });
    await routes.getByLabel(/^Cocina/).selectOption({ label: 'Cocina' });
    await routes.getByLabel(/^Barra/).selectOption({ label: 'Cocina' });
    await routes.getByLabel(es.printers.routes.receipts).selectOption({ label: 'Caja' });

    await expect(printerCard(page, 'Cocina')).toContainText('Imprime: Cocina, Barra');
    await expect(printerCard(page, 'Caja')).toContainText(es.printers.routes.receipts);
    // The receipts printer is the one the cash drawer hangs from.
    await expect(
      printerCard(page, 'Caja').getByRole('button', { name: es.printers.openDrawer }),
    ).toBeVisible();
    await expect(
      printerCard(page, 'Cocina').getByRole('button', { name: es.printers.openDrawer }),
    ).toHaveCount(0);

    await page.reload();
    await expect(printerCard(page, 'Cocina')).toContainText('Imprime: Cocina, Barra');
    await expect(routes.getByLabel(es.printers.routes.receipts)).toHaveValue(/.+/);
    await expect(printerCard(page, 'Caja')).toContainText('58 mm · 30 columnas');
  });

  test('the drawer opens through the receipts printer', async ({ page }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Caja', host: '192.168.1.50' });
    const routes = page.getByRole('region', { name: es.printers.routes.title });
    await routes.getByLabel(es.printers.routes.receipts).selectOption({ label: 'Caja' });

    const card = printerCard(page, 'Caja');
    await card.getByRole('button', { name: es.printers.openDrawer }).click();
    await expect(card.getByText(es.printing.states.printed, { exact: true })).toBeVisible();

    // ESC @, ESC R 0, ESC t 2, then the pulse on pin 2: ESC p 0 25 250. No text, no cut.
    const jobs = await page.evaluate((key) => window.__fakePrinters[key]?.jobs ?? [], KITCHEN);
    expect(jobs).toEqual([
      [0x1b, 0x40, 0x1b, 0x52, 0x00, 0x1b, 0x74, 0x02, 0x1b, 0x70, 0, 25, 250],
    ]);
  });

  test('a sample of any ticket can be put on real paper, laid out for that printer', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50', paper: 58 });

    const samples = page.getByRole('complementary', { name: es.printers.samples.title });
    await samples
      .getByLabel(es.printers.samples.which, { exact: true })
      .selectOption({ label: es.printers.samples.names.kitchenAddition });
    // Nothing to print on while the sample is on plain paper.
    await expect(samples.getByRole('button', { name: /Imprimir este ejemplo/ })).toHaveCount(0);
    await samples
      .getByLabel(es.printers.samples.on, { exact: true })
      .selectOption({ label: 'Cocina' });
    await expect(samples.getByRole('group', { name: es.printing.preview })).toHaveClass(
      /ticket-30/,
    );
    await samples.getByRole('button', { name: es.printers.samples.print('Cocina') }).click();

    await expect.poll(async () => (await paperOf(page, KITCHEN)).length).toBe(1);
    const [paper] = await paperOf(page, KITCHEN);
    expect(paper).toContain('ADICIÓN');
    expect(paper).toContain('** SIN PICANTE: ALERGIA AL');
    // What is on the screen is what went to the printer, line for line.
    const shown = await samples.getByRole('group', { name: es.printing.preview }).innerText();
    for (const line of ['Folio B-0042', '+ Tortilla de maíz azul', '1 x Flan napolitano']) {
      expect(shown).toContain(line);
      expect(paper).toContain(line);
    }
  });

  test('edit a printer and remove it; what it printed is left without a printer', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    const routes = page.getByRole('region', { name: es.printers.routes.title });
    await routes.getByLabel(/^Cocina/).selectOption({ label: 'Cocina' });

    await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.edit }).click();
    const dialog = page.getByRole('dialog', { name: es.printers.editing('Cocina') });
    await dialog.getByLabel(es.printers.form.name).fill('Cocina caliente');
    await dialog
      .getByLabel(es.printers.form.model)
      .selectOption({ label: es.printers.models.generic });
    await dialog.getByText(es.printers.form.advanced).click();
    await expect(dialog.getByLabel(es.printers.form.columns)).toHaveValue('48');
    await dialog
      .getByLabel(es.printers.form.beeper)
      .selectOption({ label: es.printers.form.beepers.builtin });
    await dialog.getByRole('button', { name: es.printers.form.save }).click();

    const card = printerCard(page, 'Cocina caliente');
    await expect(card).toContainText('Genérica · 80 mm · 48 columnas');
    await expect(card).toContainText('Imprime: Cocina');

    // The test print rings the beeper the person just set: ESC B 3 2 after the cut.
    await card.getByRole('button', { name: es.printers.test }).click();
    await expect(card.getByText(es.printing.states.printed, { exact: true })).toBeVisible();
    const jobs = await page.evaluate((key) => window.__fakePrinters[key]?.jobs ?? [], KITCHEN);
    expect(jobs[0]?.slice(-8)).toEqual([0x1d, 0x56, 0x42, 0x00, 0x1b, 0x42, 3, 2]);

    await card.getByRole('button', { name: es.printers.edit }).click();
    const edit = page.getByRole('dialog', { name: es.printers.editing('Cocina caliente') });
    await edit.getByRole('button', { name: es.printers.form.remove }).click();
    const confirm = page.getByRole('dialog', {
      name: es.printers.form.removeConfirm('Cocina caliente'),
    });
    await expect(confirm.getByText(es.printers.form.removeBody)).toBeVisible();
    await confirm.getByRole('button', { name: es.printers.form.removeYes }).click();

    await expect(page.getByRole('heading', { name: es.printers.emptyTitle })).toBeVisible();
    await expect(routes.getByLabel(/^Cocina/)).toHaveValue('none');
    await expect(routes.getByLabel(/^Cocina/)).toBeDisabled();
  });

  test('a waiter cannot open the screen, by its address either', async ({ page }) => {
    await fakeDesktopShell(page, []);
    await page.goto(shellPath('/entrar'));
    await page.getByRole('button', { name: new RegExp(`^${es.roles.waiter}`) }).click();
    await expect(navigation(page)).toBeVisible();
    await page.goto(shellPath('/dispositivos/impresoras'));
    await expect(page.getByRole('heading', { name: es.states.forbiddenTitle })).toBeVisible();
  });
});

test.describe('when a ticket does not print', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('a printer that is off: the screen says so, the job fails loudly, a retry prints once', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'off' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });

    const card = printerCard(page, 'Cocina');
    await expect(card.getByText(es.printers.health.unreachable, { exact: true })).toBeVisible();
    await expect(card.getByText(es.printing.causes.timeout)).toBeVisible();

    await card.getByRole('button', { name: es.printers.test }).click();
    // Said where nobody can miss it: a message now, and a bar that stays.
    await expect(toast(page)).toContainText(es.printing.toast('Prueba de impresión · Cocina'));
    const bar = page.locator('.print-bar');
    await expect(bar).toContainText(es.printing.attention(1));
    expect(await paperOf(page, KITCHEN)).toEqual([]);

    // Someone switches the printer on.
    await setPrinterMode(page, KITCHEN, 'ok');
    await bar.getByRole('button', { name: es.printing.attentionAction }).click();
    const job = jobsSheet(page).getByRole('listitem').first();
    await expect(job).toContainText(es.printing.states.failed);
    await expect(job).toContainText(es.printing.causes.timeout);
    await job.getByRole('button', { name: es.printing.actions.retry }).click();

    await expect(job).toContainText(es.printing.states.printed);
    await expect(bar).toHaveCount(0);
    const paper = await paperOf(page, KITCHEN);
    expect(paper).toHaveLength(1);
    // Nothing of it had been printed, so it is the ticket itself and not a copy.
    expect(paper[0]).not.toContain('REIMPRESI');
  });

  test('no paper: named on the card, the job is not sent, and it prints after a new roll', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'paperOut' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });

    const card = printerCard(page, 'Cocina');
    await expect(card.getByText(es.printers.health.paper_out, { exact: true })).toBeVisible();
    await card.getByRole('button', { name: es.printers.test }).click();
    await expect(card).toContainText(es.printing.states.failed);
    expect(await paperOf(page, KITCHEN)).toEqual([]);

    await setPrinterMode(page, KITCHEN, 'ok');
    await card.getByRole('button', { name: es.printers.check }).click();
    await expect(card.getByText(es.printers.health.ready, { exact: true })).toBeVisible();
    await card.getByRole('button', { name: es.printers.test }).click();
    await expect(card.getByText(es.printing.states.printed, { exact: true })).toBeVisible();
    expect(await paperOf(page, KITCHEN)).toHaveLength(1);
  });

  test('cut short in the middle: never sent again by itself; a person reprints it as a copy', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'hangUp' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    const card = printerCard(page, 'Cocina');
    await card.getByRole('button', { name: es.printers.test }).click();

    await expect(toast(page)).toContainText(
      es.printing.toastUncertain('Prueba de impresión · Cocina'),
    );
    await page.locator('.print-bar').getByRole('button').click();
    const job = jobsSheet(page).getByRole('listitem').first();
    await expect(job).toContainText(es.printing.states.uncertain);
    await expect(job).toContainText(es.printing.uncertainHint);
    // Half a ticket is on paper, and the app did not try again on its own.
    await page.waitForTimeout(400);
    expect(await paperOf(page, KITCHEN)).toHaveLength(1);

    // The ticket can be read on the screen, printer or no printer.
    await job.getByRole('button', { name: es.printing.actions.show }).click();
    await expect(job.getByRole('group', { name: es.printing.preview })).toContainText(
      'PRUEBA DE IMPRESIÓN',
    );

    await setPrinterMode(page, KITCHEN, 'ok');
    await job.getByRole('button', { name: es.printing.actions.reprint }).click();
    await expect(jobsSheet(page).getByText(es.printing.copyNote)).toBeVisible();
    await expect(page.locator('.print-bar')).toHaveCount(0);

    await expect.poll(async () => (await paperOf(page, KITCHEN)).length).toBe(2);
    const paper = await paperOf(page, KITCHEN);
    expect(paper[1]?.match(/REIMPRESIÓN/g)).toHaveLength(2);
  });

  test('a person who saw the ticket come out says so, and nothing is printed again', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'hangUp' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
    await page.locator('.print-bar').getByRole('button').click();

    const job = jobsSheet(page).getByRole('listitem').first();
    await job.getByRole('button', { name: es.printing.actions.confirm }).click();
    await expect(job).toContainText(es.printing.states.printed);
    await expect(page.locator('.print-bar')).toHaveCount(0);
    expect(await paperOf(page, KITCHEN)).toHaveLength(1);
  });

  test('send it to another printer: it comes out there, laid out for that paper', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [
      { address: KITCHEN, mode: 'off' },
      { address: BAR, mode: 'ok' },
    ]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    await addPrinter(page, { name: 'Barra', host: '192.168.1.51', paper: 58 });
    await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
    await page.locator('.print-bar').getByRole('button').click();

    const job = jobsSheet(page).getByRole('listitem').first();
    await job.getByRole('button', { name: es.printing.actions.sendTo('Barra') }).click();
    await expect(job).toContainText(es.printing.states.printed);
    await expect(job).toContainText('Barra');

    const [paper] = await paperOf(page, BAR);
    // The kitchen's test page, wrapped again by the app for the 30 columns of this paper:
    // its 42-column ruler takes two lines, and no line is longer than the paper.
    expect(paper).toContain('PRUEBA DE IMPRESIÓN');
    expect(paper).toContain('123456789012345678901234567890\n123456789012\n');
    expect(paper).toContain('Columnas alineadas   $1,234.50\n');
    expect(await paperOf(page, KITCHEN)).toEqual([]);
  });

  test('a ticket discarded is gone from the bar and never printed', async ({ page }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'off' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
    await page.locator('.print-bar').getByRole('button').click();

    const job = jobsSheet(page).getByRole('listitem').first();
    await job.getByRole('button', { name: es.printing.actions.cancel }).click();
    await expect(job).toContainText(es.printing.states.cancelled);
    await expect(page.locator('.print-bar')).toHaveCount(0);
  });

  test('the failure is still there after the app is closed and opened again', async ({ page }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'off' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
    await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
    await expect(page.locator('.print-bar')).toBeVisible();

    await page.reload();
    await expect(page.locator('.print-bar')).toContainText(es.printing.attention(1));
    // On every screen, not only this one.
    await page.goto(shellPath('/venta/mesas'));
    await expect(page.locator('.print-bar')).toContainText(es.printing.attention(1));
  });

  test('a printer that never answers: the ticket is "sent", and the screen says what that means', async ({
    page,
  }) => {
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'silent' }]);
    await openPrinters(page);
    await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });

    const card = printerCard(page, 'Cocina');
    await expect(card.getByText(es.printers.health.readySilent, { exact: true })).toBeVisible();
    await expect(card.getByText(es.printers.healthSilentNote)).toBeVisible();
    await card.getByRole('button', { name: es.printers.test }).click();
    await expect(card.getByText(es.printing.states.sent, { exact: true })).toBeVisible();
    await expect(card).toContainText(es.printing.sentNote);
    expect(await paperOf(page, KITCHEN)).toHaveLength(1);
  });
});

test.describe('in a browser', () => {
  test.use({ viewport: SIZES.desktop });

  test('says plainly that it cannot reach a printer, and what works where', async ({ page }) => {
    await openPrintersInBrowser(page);

    await expect(
      page.getByRole('heading', { name: es.printers.platform.browserTitle }),
    ).toBeVisible();
    await expect(page.getByText(es.printers.platform.browserBody)).toBeVisible();
    // Nothing that cannot work is offered.
    await expect(page.getByRole('button', { name: es.printers.add })).toHaveCount(0);
    await expect(page.getByRole('region', { name: es.printers.routes.title })).toHaveCount(0);

    const table = page.getByRole('table', { name: es.printers.platform.whereTitle });
    await expect(table.getByRole('row', { name: /Navegador/ })).toContainText(
      es.printers.platform.browserOnly,
    );
    await expect(table.getByRole('row', { name: /Navegador/ })).toContainText(
      es.printers.platform.here,
    );
    await expect(table.getByRole('row', { name: /Android/ })).toContainText(
      es.printers.platform.later,
    );
  });

  test('prints through the system dialog: only the ticket is on the page that prints', async ({
    page,
  }) => {
    await stubSystemPrint(page);
    await openPrintersInBrowser(page);
    await page.getByRole('button', { name: es.printers.platform.trySystem }).click();

    await expect.poll(() => page.evaluate(() => window.__printCalls)).toBe(1);
    // The dialog closed: the ticket is taken out of the page again.
    await expect(page.locator('.print-root')).toHaveCount(0);
  });

  test('the print stylesheet hides the app and shows the ticket', async ({ page }) => {
    // The dialog never closes here, so the page can be looked at as the printer sees it.
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await openPrintersInBrowser(page);
    await page.getByRole('button', { name: es.printers.platform.trySystem }).click();
    await page.emulateMedia({ media: 'print' });

    await expect(page.locator('.print-root .ticket')).toBeVisible();
    await expect(page.locator('.print-root')).toContainText('PRUEBA DE IMPRESIÓN');
    await expect(page.locator('#root')).toBeHidden();
  });

  test('a ticket asked for in a browser waits for the system dialog, and for the person', async ({
    page,
  }) => {
    await stubSystemPrint(page);
    // What a screen that prints leaves behind in a browser: a job that could not go anywhere.
    await page.addInitScript(() => {
      const at = new Date().toISOString();
      const job = {
        id: 'job-1',
        ticket: {
          kind: 'bill',
          title: 'Cuenta · Mesa 4 · B-0042',
          blocks: [{ type: 'text', text: 'PRECUENTA', align: 'center', bold: true }],
          copyLabel: 'REIMPRESIÓN',
        },
        route: { to: 'receipts' },
        printerId: null,
        printerName: null,
        state: 'failed',
        cause: 'unavailable',
        attempts: 0,
        paperLow: false,
        createdAt: at,
        updatedAt: at,
        dedupeKey: null,
        source: null,
        copyOf: null,
      };
      if (localStorage.getItem('tamal.printQueue') === null) {
        localStorage.setItem('tamal.printQueue', JSON.stringify([job]));
      }
    });
    await openPrintersInBrowser(page);

    await page.locator('.print-bar').getByRole('button').click();
    const job = jobsSheet(page).getByRole('listitem').first();
    await expect(job).toContainText(es.printing.causes.unavailable);
    // No button that cannot work: there is no printer to retry on.
    await expect(job.getByRole('button', { name: es.printing.actions.retry })).toHaveCount(0);
    await job.getByRole('button', { name: es.printing.actions.system }).click();
    await expect.poll(() => page.evaluate(() => window.__printCalls)).toBe(1);

    // The dialog closed. Only the person knows whether paper came out.
    const ask = job.getByRole('group', { name: es.printing.systemAsk });
    await expect(job).toContainText(es.printing.states.failed);
    await ask.getByRole('button', { name: es.printing.systemYes }).click();
    await expect(job).toContainText(es.printing.states.printed);
    await expect(page.locator('.print-bar')).toHaveCount(0);
  });

  test('shows how each ticket comes out, on 80 and on 58 mm paper', async ({ page }) => {
    await openPrintersInBrowser(page);
    const samples = page.getByRole('complementary', { name: es.printers.samples.title });
    const paper = samples.getByRole('group', { name: es.printing.preview });

    await expect(paper).toContainText('C O C I N A'.replaceAll(' ', ''));
    await samples
      .getByLabel(es.printers.samples.which, { exact: true })
      .selectOption({ label: es.printers.samples.names.receipt });
    await expect(paper).toContainText('TICKET DE VENTA');
    await expect(paper).toContainText('RFC TEG200101AAA');
    await expect(paper).toHaveClass(/ticket-48/);

    await samples
      .getByLabel(es.printers.samples.on, { exact: true })
      .selectOption({ label: es.printers.samples.plain58 });
    await expect(paper).toHaveClass(/ticket-32/);
  });
});

/** The four layouts, plus the two that squeeze: the smallest phone, and a phone on its side. */
const EVERY_SIZE = {
  ...SIZES,
  smallPhone: { width: 320, height: 568 },
  phoneOnItsSide: { width: 844, height: 390 },
} as const;

test.describe('at every size', () => {
  for (const size of [...SIZE_NAMES, 'smallPhone', 'phoneOnItsSide'] as const) {
    test(`nothing is wider than the screen or smaller than a finger (${size})`, async ({
      page,
    }) => {
      await page.setViewportSize(EVERY_SIZE[size]);
      await fakeDesktopShell(page, [
        { address: KITCHEN, mode: 'ok' },
        { address: BAR, mode: 'off' },
      ]);
      await openPrinters(page);
      await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
      await addPrinter(page, { name: 'Barra de la terraza', host: '192.168.1.51', paper: 58 });
      await printerCard(page, 'Barra de la terraza')
        .getByRole('button', { name: es.printers.test })
        .click();
      await expect(page.locator('.print-bar')).toBeVisible();

      expect(await stickingOut(page), 'the screen').toEqual([]);
      expect(await tooSmall(page), 'the screen').toEqual([]);

      await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.edit }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText(es.printers.form.advanced).click();
      expect(await stickingOut(page), 'the form').toEqual([]);
      expect(await tooSmall(page), 'the form').toEqual([]);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await page.locator('.print-bar').getByRole('button').click();
      await jobsSheet(page).getByRole('button', { name: es.printing.actions.show }).first().click();
      expect(await stickingOut(page), 'the jobs').toEqual([]);
      expect(await tooSmall(page), 'the jobs').toEqual([]);
    });
  }

  test('a ticket of 48 columns fits a phone 320 px wide, shrunk and whole', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openPrintersInBrowser(page);
    await page.getByRole('button', { name: es.printers.samples.open }).click();
    const dialog = page.getByRole('dialog', { name: es.printers.samples.title });
    const paper = dialog.getByRole('group', { name: es.printing.preview });
    await expect(paper).toBeVisible();

    const { paperWidth, widestLine, viewport } = await paper.evaluate((element) => ({
      paperWidth: element.getBoundingClientRect().width,
      widestLine: Math.max(
        ...[...element.querySelectorAll('.ticket-run')].map(
          (run) => run.getBoundingClientRect().right - element.getBoundingClientRect().left,
        ),
      ),
      viewport: document.documentElement.clientWidth,
    }));
    expect(paperWidth).toBeLessThanOrEqual(viewport);
    // No line runs off the paper: every column is still there.
    expect(widestLine).toBeLessThanOrEqual(paperWidth);
  });

  test('the keyboard reaches the form, fills it and saves it', async ({ page }) => {
    await page.setViewportSize(SIZES.desktop);
    await fakeDesktopShell(page, [{ address: KITCHEN, mode: 'ok' }]);
    await openPrinters(page);

    const add = page.getByRole('button', { name: es.printers.add });
    await add.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: es.printers.add });
    await expect(dialog).toBeVisible();
    // Focus is inside the dialog; the close button comes first, then the fields.
    await page.keyboard.press('Tab');
    await expect(dialog.getByLabel(es.printers.form.name)).toBeFocused();
    await page.keyboard.type('Cocina');
    await page.keyboard.press('Tab');
    await page.keyboard.type('192.168.1.50');
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(printerCard(page, 'Cocina')).toBeVisible();
    // Focus goes back to where the person was.
    await expect(add).toBeFocused();
  });
});

const TAP = 48;

/** Everything a finger or a keyboard can act on that is on screen, smaller than a finger. */
async function tooSmall(page: Page): Promise<string[]> {
  return page.evaluate((tap) => {
    const selector = 'a[href], button, input, select, textarea, summary, [role="button"]';
    return (
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((element) => element.checkVisibility({ visibilityProperty: true }))
        // Behind an open sheet nothing can be touched, whatever its size.
        .filter(
          (element) => !document.querySelector('dialog[open]') || element.closest('dialog[open]'),
        )
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width < tap - 0.5 || box.height < tap - 0.5)
        .map(
          ({ element, box }) =>
            `${element.tagName.toLowerCase()}.${element.className} "${element.innerText.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}`,
        )
    );
  }, TAP);
}

/** Anything on screen that sticks out of the app to the right or to the left. */
async function stickingOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return [...document.querySelectorAll<HTMLElement>('.app *')]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .filter((element) => !element.closest('.skip-link, .sr-only, .ticket-run'))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.right > width + 0.5 || box.left < -0.5))
      .map(({ element }) => `${element.tagName.toLowerCase()}.${element.className}`);
  });
}
