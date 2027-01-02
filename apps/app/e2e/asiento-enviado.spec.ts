import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { seatsOnThisTablet } from './r7-helpers';

/**
 * TM-2295 (blind loop r159): an agua rung on seat 2 that is seat 3's, found after Enviar. The
 * waiter taps its line, then "3" on its seat row: 2 taps, no PIN, nothing new for the kitchen
 * ("Todo enviado" stays, no void, the total the same). Then "Dividir cuenta", "Por asiento": the
 * agua is billed on seat 3's check. Seats are on for this tablet only (`seatsOnThisTablet`); its
 * table, its dishes and its tablet are its own, and the dishes leave the menu at the end.
 */

// A tap whose target never comes fails in 20 s instead of waiting out the test.
test.use({ actionTimeout: 20_000 });

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];
const GRINGA = 8500;
const AGUA = 3000;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const money = (centavos: number): string => `$${(centavos / 100).toFixed(2)}`;

async function makeDish(page: Page, word: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `${word} ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

/** Taps a dish and waits for the order to show it, so the next tap lands on a settled screen. */
async function add(page: Page, dish: string, lines: number): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(lines);
  await expect(page.getByText(`1 × ${dish} en el pedido`).first()).toBeVisible();
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});

test('a sent dish moves to another seat in 2 taps, and the split by seat bills that seat (TM-2295)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1180, height: 820 });
  const label = await giveOwnTable(page);
  await seatsOnThisTablet(page, true);
  const gringa = await makeDish(page, 'Gringa', GRINGA);
  const agua = await makeDish(page, 'Agua', AGUA);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

  // A gringa for seat 1 and the agua on seat 2 (the wrong one), sent.
  await strip(page).getByRole('button', { name: 'Asiento 1' }).click();
  await add(page, gringa, 1);
  await strip(page).getByRole('button', { name: 'Asiento 2' }).click();
  await add(page, agua, 2);
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(ticket(page)).toContainText('Todo enviado');
  await expect(page.getByTestId('order-total')).toHaveText(money(GRINGA + AGUA));

  // Tap the agua's line, then "3" on its seat row: 2 taps.
  let taps = 0;
  const tap = async (target: Locator): Promise<void> => {
    await expect(target).toBeEnabled();
    taps += 1;
    await target.click();
  };
  const line = ticket(page).locator('.pos-tline').filter({ hasText: agua });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('Asiento 2');
  await tap(line.locator('.pos-tline-main'));
  await expect(line).toHaveClass(/is-selected/);
  const row = line.getByRole('group', { name: `Asiento: ${agua}` });
  await expect(row.getByRole('button', { name: 'Asiento 2', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await tap(row.getByRole('button', { name: `Mover al asiento 3: ${agua}` }));
  await expect(line).toContainText('Asiento 3');
  await expect(row.getByRole('button', { name: 'Asiento 3', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(taps).toBeLessThanOrEqual(3);
  // Nothing for the kitchen or the bill: still all sent, no void, the same total.
  await expect(ticket(page)).toContainText('Todo enviado');
  await expect(page.getByRole('dialog')).toHaveCount(0); // no PIN asked
  await expect(page.getByTestId('order-total')).toHaveText(money(GRINGA + AGUA));

  // Por asiento: seat 1's check has the gringa, seat 3's the agua.
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  await sheet.getByRole('button', { name: /^Por asiento/ }).click();
  await expect(sheet).toBeHidden();
  const items = checks(page).getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: 'Asiento 1' })).toContainText(money(GRINGA));
  await expect(items.filter({ hasText: 'Asiento 3' })).toContainText(money(AGUA));
  await expect(page.getByTestId('order-total')).toHaveText(money(GRINGA + AGUA));
});
