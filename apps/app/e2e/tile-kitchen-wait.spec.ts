import path from 'node:path';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1541: the clock on a table's tile counts the food's wait (from the oldest dish sent and not yet
 * "Listo"), and once the kitchen marks it the tile says "Lista para servir". Against the mock API
 * with the tablet keeping its sales to itself. The minutes are read as a pattern: the unit tests
 * (`kitchenWait.test.ts`) pin the arithmetic on fixed clocks.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SHOTS = process.env.TAMAL_TILE_SHOTS;
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const SIZES = [
  { name: '390', viewport: { width: 390, height: 844 } },
  { name: '1024', viewport: { width: 1024, height: 768 } },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** #1543: the chip is a button of its own beside the tile's, in the tile's wrapper. */
const readyChip = (page: Page, label: string) =>
  page.locator('.pos-table-wrap', { has: tile(page, label) }).getByTestId('tile-kitchen-ready');

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

/** Whole inside the tile: nothing the tile's rounded edge would cut off. */
async function expectInside(target: Locator, frameOf: Locator): Promise<void> {
  const at = await target.boundingBox();
  const frame = await frameOf.boundingBox();
  if (at === null || frame === null) throw new Error('The tile is not drawn.');
  expect(at.x).toBeGreaterThanOrEqual(frame.x - 0.5);
  expect(at.x + at.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
  expect(at.y + at.height).toBeLessThanOrEqual(frame.y + frame.height + 0.5);
}

for (const size of SIZES) {
  test(`${size.name}px: the tile counts the food's wait and shows "Lista para servir" after Listo`, async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size.viewport);
    const label = await giveOwnTable(page);
    const dish = unique('Pozole');
    await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    // A table with a dish not sent yet keeps the clock of the time open.
    await tile(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await leaveOrder(page);
    await expect(tile(page, label)).toContainText(/\d+ min/);
    await expect(tile(page, label).getByTestId('tile-kitchen-wait')).toHaveCount(0);

    // After "Enviar" the clock counts from the send.
    await tile(page, label).click();
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    const wait = tile(page, label).getByTestId('tile-kitchen-wait');
    await expect(wait).toHaveText(/En cocina \d+ min/);
    await expect(readyChip(page, label)).toHaveCount(0);
    await expectInside(tile(page, label).locator('.pos-table-time'), tile(page, label));
    await expectInside(tile(page, label).locator('.pos-table-amount'), tile(page, label));
    if (SHOTS !== undefined && info.project.name === 'chromium') {
      await page.screenshot({ path: path.join(SHOTS, `after-waiting-${size.name}.png`) });
    }

    // The kitchen taps "Listo": the tile says so and the clock is gone.
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(ticket).toHaveCount(1);
    await ticket.getByRole('button', { name: /^Listo/ }).click();
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    const ready = readyChip(page, label);
    await expect(ready).toHaveText('Lista para servir');
    await expect(tile(page, label).getByTestId('tile-kitchen-wait')).toHaveCount(0);

    // The chip stays inside its tile.
    await expectInside(ready, tile(page, label));
    await expectInside(tile(page, label).locator('.pos-table-amount'), tile(page, label));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      size.viewport.width,
    );
    if (SHOTS !== undefined && info.project.name === 'chromium') {
      await page.screenshot({ path: path.join(SHOTS, `after-ready-${size.name}.png`) });
    }
  });
}
