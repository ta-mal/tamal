import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1594: on an order with no table (Venta rápida, Para llevar) Cobrar sends the unsent dishes and
 * opens the pay sheet at once, with no "Hay 1 platillo sin enviar" question; a printer that does
 * not answer never keeps the cashier off the pay sheet. A table order keeps the question (#1194).
 * Against the shared mock: each test has its own dish names and its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const question = (page: Page) => page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** The native shell's printer: records every ticket it prints. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { stationName: string }) => {
        w.printed.push(job.stationName);
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed?: string[] }).printed ?? []);

/** A $45.00 dish of its own; returns its name. */
async function makeDrink(page: Page): Promise<string> {
  const name = unique('Cerveza');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$45.00');
}

/** A tablet on a counter order (`button`) with one unsent $45.00 drink. */
async function counterOrder(page: Page, button: string, printer: boolean): Promise<void> {
  const name = await makeDrink(page);
  if (printer) await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: button })
    .click();
  await expect(page.getByRole('heading', { name: button })).toBeVisible();
  await addDish(page, name);
}

test.describe('Cobrar on an order with no table (#1594)', () => {
  for (const button of ['Venta rápida', 'Para llevar']) {
    test(`${button}: Cobrar sends the dish and opens the pay sheet with no question`, async ({
      page,
    }) => {
      await counterOrder(page, button, true);
      await ticket(page)
        .getByRole('button', { name: /^Cobrar/ })
        .click();
      await expect(pay(page)).toBeVisible();
      await expect(question(page)).toHaveCount(0);
      // The dish went out through the normal send: one ticket, and the order shows it sent.
      expect(await printed(page)).toHaveLength(1);
      await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    });
  }

  test('with no printer answering the pay sheet still opens, and says the ticket did not print', async ({
    page,
  }) => {
    await counterOrder(page, 'Venta rápida', false);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await expect(pay(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    await expect(pay(page).getByTestId('pay-send-note')).toBeVisible();
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('a drink paid by card takes 5 taps from the first dish to Listo', async ({ page }) => {
    const name = await makeDrink(page);
    await plugPrinter(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Venta rápida' })
      .click();
    await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
    let taps = 0;
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    taps += 1;
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    taps += 1;
    await expect(pay(page)).toBeVisible();
    await pay(page).getByRole('radio', { name: 'Tarjeta' }).click();
    taps += 1;
    await pay(page).getByRole('button', { name: 'Cobrar $45.00' }).click();
    taps += 1;
    const done = page.getByRole('dialog', { name: 'Cobrado' });
    await expect(done).toBeVisible();
    await done.getByRole('button', { name: 'Listo' }).click();
    taps += 1;
    await expect(pay(page)).toHaveCount(0);
    expect(taps).toBeLessThanOrEqual(5);
  });

  test('a table order still asks about the unsent dish (#1194)', async ({ page }) => {
    const label = await giveOwnTable(page);
    const name = await makeDrink(page);
    await plugPrinter(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
      })
      .click();
    await addDish(page, name);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await expect(question(page)).toBeVisible();
    await expect(pay(page)).toHaveCount(0);
  });
});
