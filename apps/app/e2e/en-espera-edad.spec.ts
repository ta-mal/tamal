import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, floorDrawn, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2169 (proposed, recommended default (waiter loop r133)): a main held "En espera" shows how
 * long the rest of its order has been out, turns amber once the kitchen marked every sent dish
 * "Listo", and then "Mandar 1 en espera" on the tile sends it in one tap. Its own table and
 * dishes on the shared mock; what it sells stays on its tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const wrap = (page: Page, label: string) =>
  page.locator('.pos-table-wrap', { has: tile(page, label) });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (kitchen === undefined) throw new Error('No Cocina in the demo.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
}

/** A printer that accepts each kitchen ticket, as the native shell's driver would. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

async function add(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).locator('.pos-tline-main', { hasText: name })).toBeVisible();
}

test('a held main shows its age, turns amber after the starter is Listo, and one tap sends it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const label = await giveOwnTable(page);
  const starter = unique('Quesadilla');
  const main = unique('Huarache');
  await makeDish(page, starter);
  await makeDish(page, main);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);

  // Ring both, hold the main, send the starter.
  await tile(page, label).click();
  await add(page, starter);
  await add(page, main);
  await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
  await ticket(page)
    .getByRole('checkbox', { name: `Enviar ${main}` })
    .click();
  await ticket(page)
    .getByRole('button', { name: /Enviar \(1\) · 1 en espera/ })
    .click();
  await expect(page.getByTestId('sent-toast')).toContainText('enviado a');
  // Everything that could go was sent: the screen goes back to Mesas by itself (design 5.3).
  await floorDrawn(page);

  // The starter is still in the kitchen: the held main has its age, calm, and no chip.
  const waiting = tile(page, label).getByTestId('tile-waiting');
  await expect(waiting.locator('[aria-hidden="true"]')).toHaveText(/^1 en espera · \d+ min$/);
  await expect(waiting.locator('.pos-sr')).toHaveText(
    /^1 en espera desde hace (\d+ min|menos de un minuto)/,
  );
  await expect(waiting).not.toHaveAttribute('data-late', 'true');
  await expect(wrap(page, label).getByTestId('tile-send-held')).toHaveCount(0);

  // The cook marks the starter Listo.
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  const cook = page.getByTestId('cocina-ticket').filter({ hasText: starter });
  await expect(cook).toHaveCount(1);
  await cook.getByRole('button', { name: /^Listo/ }).click();
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);

  // Nothing is left in the kitchen: the age is amber and the chip offers the main.
  await expect(waiting).toHaveAttribute('data-late', 'true');
  const chip = wrap(page, label).getByTestId('tile-send-held');
  await expect(chip).toHaveText('Mandar 1 en espera');

  // Both chips ("Lista para servir" and this one) sit whole inside the tile, one above the other.
  const serve = wrap(page, label).getByTestId('tile-kitchen-ready');
  await expect(serve).toHaveText('Lista para servir');
  const box = async (target: Locator) => {
    const at = await target.boundingBox();
    if (at === null) throw new Error('Not drawn.');
    return at;
  };
  const [frame, held, ready, amount] = [
    await box(tile(page, label)),
    await box(chip),
    await box(serve),
    await box(tile(page, label).locator('.pos-table-amount')),
  ];
  for (const inner of [held, ready, amount]) {
    expect(inner.x).toBeGreaterThanOrEqual(frame.x - 0.5);
    expect(inner.x + inner.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
    expect(inner.y + inner.height).toBeLessThanOrEqual(frame.y + frame.height + 0.5);
  }
  expect(ready.y + ready.height).toBeLessThanOrEqual(held.y + 0.5);
  if (process.env.TAMAL_TILE_SHOTS !== undefined) {
    await page.screenshot({ path: `${process.env.TAMAL_TILE_SHOTS}/held-chip.png` });
  }

  // One tap sends it to Cocina; the hold and the chip are gone.
  await chip.click();
  await expect(page.getByText(`Mesa ${label}: enviado a Cocina`)).toBeVisible();
  await expect(tile(page, label).getByTestId('tile-waiting')).toHaveCount(0);
  await expect(wrap(page, label).getByTestId('tile-send-held')).toHaveCount(0);
  // The main is in the kitchen now: the starter is done, the main is not ("1 de 2 listos").
  await expect(tile(page, label).getByTestId('tile-kitchen-partial')).toContainText(
    '1 de 2 listos',
  );
});
