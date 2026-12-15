import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * The ticket's action buttons stay where the waiter's finger is (#953). A dish lands a moment
 * after its tap and the ticket grows; "Cobrar" used to slide down by a whole line under the
 * next tap and the tap missed (measured: 184 px in Firefox). These taps use the spot the button
 * had before, like a finger does, and never wait for the dish to land first.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const screens = [
  { name: 'tablet landscape', viewport: { width: 1180, height: 820 } },
  { name: 'tablet portrait', viewport: { width: 820, height: 1180 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const pay = (page: Page) => ticket(page).getByRole('button', { name: /^Cobrar/ });
const bill = (page: Page) => ticket(page).getByRole('button', { name: 'Cuenta', exact: true });

/** A dish tap: each dish is a new line, so the ticket grows with every one. */
async function tap(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await dishButton(page, name).click();
}

/** A table of its own with an order that already has one dish, and the names of 7 more dishes. */
async function seat(page: Page): Promise<string[]> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const names = Array.from({ length: 8 }, (_, n) => unique(`Agua${n}`));
  for (const name of names) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 3500 },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  await tap(page, names[0] ?? '');
  await expect(page.getByTestId('order-total')).toHaveText('$35.00');
  return names.slice(1);
}

const dishButton = (page: Page, name: string) =>
  menu(page).getByRole('button', { name: new RegExp(name) });

/** The middle of a button, in the page as it is now (a finger remembers the screen, not the DOM). */
async function middle(button: Locator): Promise<{ x: number; y: number }> {
  const box = await button.boundingBox();
  if (box === null) throw new Error('The button is not on the screen.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const screen of screens) {
  test.describe(`the ticket's buttons stay put, ${screen.name} (#953)`, () => {
    test.use({ viewport: screen.viewport });

    test('Cobrar and Cuenta have the same place before and after a dish lands', async ({
      page,
    }) => {
      const names = await seat(page);
      const before = { pay: await pay(page).boundingBox(), bill: await bill(page).boundingBox() };
      expect(before.pay).not.toBeNull();
      for (const [index, name] of names.entries()) {
        await tap(page, name);
        await expect(page.getByTestId('order-total')).toHaveText(
          `$${(35 * (index + 2)).toFixed(2)}`,
        );
        expect(await pay(page).boundingBox()).toEqual(before.pay);
        expect(await bill(page).boundingBox()).toEqual(before.bill);
      }
    });

    test('a dish tap and then Cobrar at once opens the payment, every time', async ({ page }) => {
      // A phone stacks the ticket under the menu: the waiter scrolls between the two, so there
      // is no one spot to tap twice. Its buttons are held by the position test above.
      test.skip(screen.name === 'phone', 'the phone scrolls between the menu and the ticket');
      const names = await seat(page);
      for (const name of names.slice(0, 5)) {
        const spot = await middle(pay(page));
        await tap(page, name);
        // No waiting for the total: the finger goes to where Cobrar was.
        await page.mouse.click(spot.x, spot.y);
        await expect(page.getByRole('dialog', { name: 'Cobrar' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Cobrar' })).toHaveCount(0);
      }
    });
  });
}
