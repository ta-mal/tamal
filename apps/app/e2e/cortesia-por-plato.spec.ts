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

/**
 * #1744 (proposed, recommended default "cortesia-por-plato", waiter loop r35), against the mock
 * API: one of two Gringas on a sent line comes back cold. Ana taps the line, Descuento, Cortesía
 * ("¿Cuántos?" already says 1 de 2), a reason, and Marisol's PIN: only that one is free, as a
 * courtesy ("1 cortesía"), and the bill drops by one Gringa. A line of one asks nothing new. The
 * mock is shared and never reset: every test makes its own dishes (taken off the menu again),
 * sells on a table of its own and keeps what it sells on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Descuento / });
const tableOf = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, price: number, made: string[]): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no category.');
  const name = unique('Gringa');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price },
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

/**
 * As Ana, on a table of this test's own: `times` taps of a $85.00 dish (one line) and a $45.00
 * drink, sent to the kitchen; the order is open again on the tablet. Gives the dish's name.
 */
async function sentTable(page: Page, times: number, made: string[]): Promise<string> {
  const label = await giveOwnTable(page);
  const dish = await makeDish(page, 8500, made);
  const drink = await makeDish(page, 4500, made);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await tableOf(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  for (const name of [...Array.from({ length: times }, () => dish), drink]) {
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    await expect(ticket(page).getByRole('button', { name: `Descuento en ${name}` })).toHaveCount(1);
  }
  const total = 8500 * times + 4500;
  const pesos = `$${(total / 100).toFixed(2)}`;
  await expect(page.getByTestId('order-total')).toHaveText(pesos);
  await addedNoticeGone(page, drink);
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(tableOf(page, label)).toContainText(pesos);
  await tableOf(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText(pesos);
  return dish;
}

/** Taps that are not PIN digits, each after the screen it led to has settled. */
function counted(): { tap: (target: Locator) => Promise<void>; taps: () => number } {
  let n = 0;
  return {
    tap: async (target) => {
      await expect(target).toBeEnabled();
      await target.click();
      n += 1;
    },
    taps: () => n,
  };
}

async function dropDishes(page: Page, made: string[]): Promise<void> {
  // The mock is shared: the dishes this test added go with it.
  for (const id of made) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
}

test.describe('a courtesy on one dish of a line (#1744)', () => {
  test('1 of 2 Gringas: 4 taps and the PIN, one comes off as a courtesy', async ({ page }) => {
    const made: string[] = [];
    try {
      const dish = await sentTable(page, 2, made);
      const { tap, taps } = counted();
      await tap(ticket(page).locator('.pos-tline-main', { hasText: dish }));
      await tap(ticket(page).getByRole('button', { name: `Descuento en ${dish}` }));
      await expect(sheet(page)).toBeVisible();
      await tap(sheet(page).getByRole('radio', { name: 'Cortesía', exact: true }));
      // "¿Cuántos?" with 1 already chosen: no tap for the usual case.
      await expect(sheet(page).getByTestId('courtesy-count')).toHaveText('1 de 2');
      await expect(sheet(page)).toContainText('La cortesía deja sin costo 1 artículo.');
      await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
        'Cortesía en 1 de 2 · −$85.00 · la cuenta queda en $130.00',
      );
      await tap(sheet(page).getByRole('radio', { name: 'Queja del cliente' }));
      const marisol = sheet(page).getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await tap(marisol);
      await expect(sheet(page).locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');

      await expect(sheet(page)).toHaveCount(0);
      await expect(page.getByTestId('order-total')).toHaveText('$130.00');
      const line = ticket(page).getByTestId('line-discount');
      await expect(line).toContainText('1 cortesía');
      await expect(line).toContainText('Queja del cliente');
      await expect(line).toContainText('Lo dio Ana · Autorizó Marisol');
      await expect(line).not.toContainText('menos');
      // Tap the line, Descuento, Cortesía, the reason (and Marisol when the picker shows).
      expect(taps()).toBeLessThanOrEqual(5);
    } finally {
      await dropDishes(page, made);
    }
  });

  test('a line of one asks nothing new: the whole dish is free, as before', async ({ page }) => {
    const made: string[] = [];
    try {
      const dish = await sentTable(page, 1, made);
      await ticket(page).locator('.pos-tline-main', { hasText: dish }).click();
      await ticket(page)
        .getByRole('button', { name: `Descuento en ${dish}` })
        .click();
      await sheet(page).getByRole('radio', { name: 'Cortesía', exact: true }).click();
      await expect(sheet(page)).toContainText('La cortesía deja el artículo en $0.00.');
      await expect(sheet(page).getByText('¿Cuántos?')).toHaveCount(0);
      await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
        'Descuento $85.00 · quedaría en $0.00',
      );
    } finally {
      await dropDishes(page, made);
    }
  });

  test('"+" up to 2 de 2 frees the whole line, still a courtesy', async ({ page }) => {
    const made: string[] = [];
    try {
      const dish = await sentTable(page, 2, made);
      await ticket(page).locator('.pos-tline-main', { hasText: dish }).click();
      await ticket(page)
        .getByRole('button', { name: `Descuento en ${dish}` })
        .click();
      await sheet(page).getByRole('radio', { name: 'Cortesía', exact: true }).click();
      await expect(sheet(page).getByRole('button', { name: 'Uno menos' })).toBeDisabled();
      await sheet(page).getByRole('button', { name: 'Uno más' }).click();
      await expect(sheet(page).getByTestId('courtesy-count')).toHaveText('2 de 2');
      await expect(sheet(page).getByRole('button', { name: 'Uno más' })).toBeDisabled();
      await expect(sheet(page).getByTestId('discount-preview')).toHaveText(
        'Cortesía en 2 de 2 · −$170.00 · la cuenta queda en $45.00',
      );
      await sheet(page).getByRole('radio', { name: 'Queja del cliente' }).click();
      const marisol = sheet(page).getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet(page).locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(sheet(page)).toHaveCount(0);
      await expect(page.getByTestId('order-total')).toHaveText('$45.00');
      const line = ticket(page).getByTestId('line-discount');
      await expect(line).toContainText('Cortesía');
      await expect(line).not.toContainText('1 cortesía');
    } finally {
      await dropDishes(page, made);
    }
  });
});
