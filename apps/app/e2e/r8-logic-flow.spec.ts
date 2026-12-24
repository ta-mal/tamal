import { expect, type Page, test } from '@playwright/test';
import { tapDish } from './helpers';
import {
  addDish,
  makeDishes,
  menu,
  plugPrinter,
  startTablet,
  ticket,
  unique,
} from './r8-logic-helpers';

/**
 * Round 8 (#1322, #1323, #1330): the bill after "Enviar y ver cuenta", "Lo más pedido" holding
 * its order during a visit, and no question about "0 platillos". Against the shared mock: every
 * dish, table and tablet is this test's own.
 */

const tabs = (page: Page) => menu(page).getByRole('group', { name: 'Categorías' });
const faces = (page: Page) => menu(page).locator('.pos-item');
const bill = (page: Page) => page.getByRole('dialog', { name: 'Cuenta', exact: true });

/** The tablet hears of no order but its own, so the ranking is only what this test sells. */
async function onlyOwnSales(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      const snapshot = path.endsWith('/v1/pos/snapshot');
      if (!response.ok || !(snapshot || path.endsWith('/v1/pos/sync/pull'))) return response;
      const body = (await response.clone().json()) as Record<string, unknown>;
      if (snapshot) {
        body.open_orders = [];
        body.shift_orders = [];
      } else {
        const changes = body.changes as Record<string, unknown> | undefined;
        if (changes !== undefined) changes.orders = [];
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  });
}

async function quickSale(page: Page): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Venta rápida' })
    .click();
  await expect(menu(page)).toBeVisible();
}

const send = (page: Page) => ticket(page).getByRole('button', { name: /^Enviar/ });

test.describe('"Lo más pedido" keeps its order during a visit (#1323)', () => {
  test('tiles never move while dishes are added and sent; the next visit re-sorts', async ({
    page,
  }) => {
    const a = unique('Alfa');
    const b = unique('Beta');
    await makeDishes(page, { [a]: 4000, [b]: 4000 });
    // No printer: a send stays on the order screen with its notice, as on the blind-test tablets.
    await onlyOwnSales(page);
    const label = await startTablet(page);
    const mesa = page.locator('.pos-table', { hasText: label });
    const top = tabs(page).getByRole('button', { name: /^Lo más pedido/ });
    const leaders = async (first: string, second: string) => {
      await expect(top).toHaveAttribute('aria-pressed', 'true');
      await expect(faces(page).nth(0)).toContainText(first);
      await expect(faces(page).nth(1)).toContainText(second);
    };

    // Entry 1: Alfa three times, Beta once.
    await mesa.click();
    for (const name of [a, a, a, b]) await addDish(page, name);
    await send(page).click();
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();

    // Entry 2: sorted now, Alfa first. Beta is sold four more times: five against three, yet no
    // tile moves under the finger while she adds, sends and adds again.
    await mesa.click();
    await leaders(a, b);
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
    for (let i = 0; i < 4; i += 1) await tapTile(page, 1);
    await send(page).click();
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    await leaders(a, b);
    await tapTile(page, 1);
    await tapTile(page, 0);
    await leaders(a, b);
    await send(page).click();
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();

    // Entry 3, the next round of the same table: the tiles are where she left them.
    await mesa.click();
    await leaders(a, b);
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();

    // Another order sorts afresh: Beta leads.
    await quickSale(page);
    await leaders(b, a);
  });
});

/** Taps the tile at `index` of the tab as it stands. */
async function tapTile(page: Page, index: number): Promise<void> {
  await tapDish(faces(page).nth(index));
}

test.describe('Enviar y ver cuenta (#1322)', () => {
  for (const printer of [true, false]) {
    test(`opens the bill after sending nine dishes, ${printer ? 'with' : 'without'} a printer`, async ({
      page,
    }) => {
      const names = Array.from({ length: 9 }, (_, i) => unique(`Plato${String(i)}`));
      await makeDishes(page, Object.fromEntries(names.map((n) => [n, 3000])));
      if (printer) await plugPrinter(page);
      const label = await startTablet(page);
      await page.locator('.pos-table', { hasText: label }).click();
      for (const name of names) await addDish(page, name);
      await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Hay 9 platillos sin enviar' })
        .getByRole('button', { name: 'Enviar y ver cuenta' })
        .click();
      await expect(bill(page)).toBeVisible();
      await expect(page.getByTestId('bill-row-unsent')).toHaveCount(0);
      await expect(page.getByTestId('bill-total')).toHaveText('$270.00');
      if (!printer) await expect(bill(page).getByRole('alert')).toBeVisible();
    });
  }
});

test.describe('Volver while a send is out (#1330)', () => {
  test('no question about 0 dishes: it waits for the send, then leaves', async ({ page }) => {
    const name = unique('Sopa');
    await makeDishes(page, { [name]: 5000 });
    // A slow printer that then fails: the dish is marked sent, the screen stays with its notice.
    await plugPrinter(page, 700, false);
    const label = await startTablet(page);
    await page.locator('.pos-table', { hasText: label }).click();
    await addDish(page, name);
    await send(page).click();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(page.getByRole('dialog', { name: /sin enviar/ })).toHaveCount(0);
    await expect(page.locator('.pos-table', { hasText: label })).toBeVisible();
    await expect(page.getByRole('dialog', { name: /sin enviar/ })).toHaveCount(0);
  });

  test('printer-less, tablet fast: Enviar then Volver at once never shows "Hay 0 platillos"', async ({
    page,
  }) => {
    const name = unique('Caldo');
    await makeDishes(page, { [name]: 5000 });
    const label = await startTablet(page);
    await page.locator('.pos-table', { hasText: label }).click();
    await addDish(page, name);
    await send(page).click();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    // The send stays on screen with its notice (no printer): the waiter is asked nothing about
    // dishes that went out, and the screen lets her go once the send settled.
    await expect(page.getByRole('dialog', { name: /sin enviar/ })).toHaveCount(0);
    await expect(page.locator('.pos-table', { hasText: label })).toBeVisible();
  });
});
