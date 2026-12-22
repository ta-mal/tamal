import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';

/**
 * #1194: Cobrar with dishes nobody sent asks once ("Hay 1 platillo sin enviar"): "Enviar y cobrar"
 * is the main button and "Cobrar sin enviar" the second. With nothing unsent Cobrar opens the pay
 * sheet at once. Against the shared mock: every dish and test has its own names and table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const question = (page: Page) => page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** The native shell's printer: takes every document, so a send is clean. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** A tablet on its own table with one $210.00 dish added and not sent. */
async function unsentOrder(page: Page, printer: boolean): Promise<{ label: string }> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  if (printer) await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  return { label };
}

test.describe('Cobrar with dishes unsent (#1194)', () => {
  test('"Cobrar sin enviar" opens the pay sheet and the dish stays unsent', async ({ page }) => {
    await unsentOrder(page, true);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await expect(question(page)).toBeVisible();
    await expect(pay(page)).toHaveCount(0);
    await question(page).getByRole('button', { name: 'Cobrar sin enviar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toBeVisible();
  });

  test('"Enviar y cobrar" sends the dish, then opens the pay sheet', async ({ page }) => {
    await unsentOrder(page, true);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await question(page).getByRole('button', { name: 'Enviar y cobrar' }).click();
    await expect(pay(page)).toBeVisible();
    // Sent: the order is still on screen under the sheet, not back on Mesas.
    await expect(page.getByTestId('order-total')).toHaveText('$210.00');
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('a second tap on Cobrar while the dish is going out does not send the waiter to Mesas', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () =>
          new Promise((done) =>
            setTimeout(() => {
              done({ ok: true });
            }, 1500),
          ),
      };
    });
    await unsentOrder(page, false);
    const cobrar = ticket(page).getByRole('button', { name: /^Cobrar/ });
    await cobrar.click();
    await question(page).getByRole('button', { name: 'Enviar y cobrar' }).click();
    await cobrar.click({ force: true });
    await expect(pay(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  });

  test('with no printer the dish is sent anyway, the notice stays up and Cobrar then opens at once', async ({
    page,
  }) => {
    await unsentOrder(page, false);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await question(page).getByRole('button', { name: 'Enviar y cobrar' }).click();
    await expect(ticket(page).getByRole('alert')).toBeVisible();
    await expect(pay(page)).toHaveCount(0);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await expect(pay(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  test('with nothing unsent, Cobrar opens the pay sheet with no question', async ({ page }) => {
    await unsentOrder(page, true);
    await ticket(page)
      .getByRole('button', { name: /^Enviar/ })
      .click();
    await page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' }).click();
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    await expect(pay(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  test("Cobrar from the table's sheet asks too", async ({ page }) => {
    const { label } = await unsentOrder(page, true);
    await leaveOrder(page);
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await expect(question(page)).toBeVisible();
    await expect(pay(page)).toHaveCount(0);
    await question(page).getByRole('button', { name: 'Cobrar sin enviar' }).click();
    await expect(pay(page)).toBeVisible();
  });
});
