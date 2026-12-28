import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  addedNoticeGone,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55), against the mock API:
 * a kid's birthday. Ana adds a flan, makes it a courtesy with Marisol's PIN, then opens Cambiar,
 * types "Cantar Las Mañanitas" and taps Guardar: the note is saved with no PIN, the flan stays
 * free, and Cocina's ticket shows the note. The sheet says first what it can still change. The
 * mock is shared and never reset: the test makes its own dish (taken off the menu again), sells
 * on a table of its own and keeps the sale on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const NOTE = 'Cantar Las Mañanitas';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tableOf = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, made: string[]): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no category.');
  const name = unique('Flan');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4500 },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

/** What the native shell does: takes every document, so Enviar never waits on paper. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

test.describe('a note on a courtesy reaches the kitchen (#1838)', () => {
  test('courtesy flan, then "Cantar Las Mañanitas" in 3 taps, and Cocina shows it', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const made: string[] = [];
    try {
      const label = await giveOwnTable(page);
      const dish = await makeDish(page, made);
      await plugPrinter(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await tableOf(page, label).click();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
      await addedNoticeGone(page, dish);
      await expect(page.getByTestId('order-total')).toHaveText('$45.00');

      // The courtesy, with Marisol's PIN.
      await ticket(page).locator('.pos-tline-main', { hasText: dish }).click();
      await ticket(page)
        .getByRole('button', { name: `Descuento en ${dish}` })
        .click();
      const discount = page.getByRole('dialog', { name: /^Descuento / });
      await discount.getByRole('radio', { name: 'Cortesía', exact: true }).click();
      await discount.getByRole('radio', { name: 'Cortesía de la casa' }).click();
      const marisol = discount.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(discount.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(discount).toHaveCount(0);
      await expect(page.getByTestId('order-total')).toHaveText('$0.00');

      // The note: Cambiar, type it, Guardar.
      let taps = 0;
      const tap = async (target: Locator) => {
        await expect(target).toBeVisible();
        await expect(target).toBeEnabled();
        taps += 1;
        await target.click();
      };
      await tap(ticket(page).getByRole('button', { name: `Cambiar ${dish}`, exact: true }));
      const sheet = page.getByRole('dialog', { name: dish });
      await expect(sheet.getByTestId('discount-locked')).toHaveText(
        'Esta línea tiene un descuento. Para cambiar la cantidad o un extra con precio, quítalo primero. La nota sí puedes cambiarla.',
      );
      await expect(sheet.getByRole('button', { name: 'Más', exact: true })).toBeDisabled();
      const note = sheet.getByPlaceholder('Otra indicación');
      await tap(note);
      await note.fill(NOTE);
      await tap(sheet.getByRole('button', { name: /^Guardar/ }));
      await expect(sheet).toHaveCount(0);
      expect(taps).toBe(3);

      await expect(page.getByText('Ese artículo tiene un descuento.')).toHaveCount(0);
      const line = ticket(page).locator('.pos-tline', { hasText: dish });
      await expect(line).toContainText(NOTE);
      await expect(line.getByTestId('line-discount')).toContainText('Cortesía');
      await expect(page.getByTestId('order-total')).toHaveText('$0.00');

      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);

      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      const kitchen = page.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(kitchen).toHaveCount(1);
      await expect(kitchen).toContainText(NOTE);
    } finally {
      // The mock is shared: the dish this test added goes with it.
      for (const id of made) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
