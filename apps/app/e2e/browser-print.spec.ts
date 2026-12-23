import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * Printing from the browser (TM-1406): a send to the kitchen and "Cuenta" open the computer's
 * print dialog with the ticket on an 80 mm page. The test stands in for the dialog: it replaces
 * `window.print` with a program that records what the page would have printed, so no printer
 * (and no dialog) is needed.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SAMPLES = process.env.TAMAL_PRINT_SAMPLES;

interface Printed {
  title: string;
  kind: string;
  lines: string[];
  html: string;
}

async function stubPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: Printed[] };
    w.printed = [];
    window.print = () => {
      const root = document.getElementById('tamal-print-root');
      const ticket = root?.querySelector<HTMLElement>('.print-ticket');
      w.printed.push({
        title: ticket?.dataset.title ?? '',
        kind: ticket?.dataset.kind ?? '',
        lines: Array.from(ticket?.children ?? []).map((line) => line.textContent),
        html: root?.outerHTML ?? '',
      });
    };
  });
}

const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: Printed[] }).printed);

/** The settings of this computer are saved once the tablet's first download is stored. */
async function printFromBrowser(page: Page, settings: Record<string, unknown>): Promise<void> {
  await enter(page, 'Beto', '2222');
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.evaluate((value) => {
    window.localStorage.setItem('tamal.print.browser', JSON.stringify({ version: 1, ...value }));
  }, settings);
  await page.reload();
  await enter(page, 'Beto', '2222');
}

async function seatWithDish(
  page: Page,
  settings: Record<string, unknown> = { enabled: true },
): Promise<string> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Tinga ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  await stubPrint(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await printFromBrowser(page, settings);
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$35.00');
  return name;
}

/** The ticket on a page of 80 mm, as the dialog's preview would show it (Chromium only). */
async function savePdf(page: Page, job: Printed, file: string): Promise<void> {
  if (SAMPLES === undefined) return;
  const sheet = await page.context().newPage();
  await sheet.goto('/');
  await sheet.evaluate((html) => {
    document.body.classList.add('printing-ticket');
    document.body.insertAdjacentHTML('beforeend', html);
  }, job.html);
  await sheet.emulateMedia({ media: 'print' });
  await sheet.pdf({ path: path.join(SAMPLES, file), width: '80mm', printBackground: true });
  await sheet.close();
  writeFileSync(path.join(SAMPLES, `${file}.txt`), job.lines.join('\n'));
}

test.describe('browser printing (TM-1406)', () => {
  test('sending to the kitchen prints the comanda on the page', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    const name = await seatWithDish(page);
    await page.getByRole('button', { name: /^Enviar \(1\)/ }).click();
    await expect.poll(async () => (await printed(page)).length).toBe(1);
    const [job] = await printed(page);
    expect(job?.kind).toBe('kitchen');
    expect(job?.lines.join('\n')).toContain(name);
    // 80 mm, 42 characters: no line is wider than the paper.
    const widest = Math.max(0, ...(job?.lines ?? []).map((l) => l.length));
    expect(widest).toBeLessThanOrEqual(42);
    // Nothing stays on the page once it was handed to the browser.
    await expect(page.locator('#tamal-print-root')).toHaveCount(0);
    if (browserName === 'chromium' && job !== undefined) await savePdf(page, job, 'comanda.pdf');
  });

  test('Cuenta prints the bill on the page', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    const name = await seatWithDish(page);
    await page.getByRole('button', { name: /^Enviar \(1\)/ }).click();
    await expect.poll(async () => (await printed(page)).length).toBe(1);
    // After a send the waiter is back on the floor: open the table again.
    await page.getByRole('button', { name: /^Mesa \w+ Abierta Beto/ }).click();
    await orderOpened(page);
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: 'Cuenta', exact: true })
      .click();
    await expect
      .poll(async () => (await printed(page)).filter((p) => p.kind === 'bill').length)
      .toBe(1);
    const job = (await printed(page)).find((p) => p.kind === 'bill');
    expect(job?.lines.join('\n')).toContain(name);
    expect(job?.lines.join('\n')).toContain('35.00');
    if (browserName === 'chromium' && job !== undefined) await savePdf(page, job, 'cuenta.pdf');
  });

  test('a computer that does not print here sends without printing', async ({ page }) => {
    test.setTimeout(120_000);
    await seatWithDish(page, { enabled: false });
    await page.getByRole('button', { name: /^Enviar \(1\)/ }).click();
    // The order went out: its line left the unsent count.
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    expect(await printed(page)).toEqual([]);
  });
});
