import { type Page } from '@playwright/test';
import { expect, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1806 "propina-quien-cobra" (waiter loop r45), against the mock. A tip belongs to whoever holds
 * the table when the guest pays (the shared vectors prove the money on the server and the
 * tablet). Here: the manager's hand-over sheets say so before the tap, the toast names who gets
 * the tips from now on, and Ana's Mi turno lists the tables she handed on with "propina: Beto".
 * Also the round's nit: the rail's "Mesas" goes back to Mesas from an open order. Every test sells
 * on tables of its own and keeps what it sells on its own tablet: the mock is shared and never
 * reset.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const RULE_COUNTS =
  'Las propinas ya cobradas no cambian de dueño; las que se cobren desde ahora serán de quien elijas.';
const FROM_NOW_BETO = 'Las propinas que se cobren desde ahora serán de Beto.';

// The dishes a test makes are archived when it ends, by the menu reporter (#1172).
async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const more = (page: Page, label: string) =>
  page.getByRole('button', { name: `Acciones de Mesa ${label}` });

/** Ana sells a dish on each of `n` tables of the test's own and leaves it unsent. */
async function anaWithTables(page: Page, n: number): Promise<string[]> {
  const labels: string[] = [];
  for (let i = 0; i < n; i += 1) labels.push(await giveOwnTable(page));
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  for (const label of labels) {
    await tile(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await leaveOrder(page);
    await keptSalesSettled(page);
  }
  return labels;
}

test.describe('Whose the tips are after a hand-over (#1806)', () => {
  test('the bulk sheet and its toast say it, and Ana’s Mi turno reads "propina: Beto"', async ({
    page,
  }) => {
    const labels = await anaWithTables(page, 2);
    const [first = '', second = ''] = labels;
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect(tile(page, first)).toContainText('Ana');

    await more(page, first).click();
    await page
      .getByRole('dialog', { name: `Mesa ${first}` })
      .getByRole('button', { name: /^Pasar todas sus mesas a…/ })
      .click();
    const names = page.getByRole('dialog', { name: 'Mesas de Ana' });
    await expect(names.getByTestId('tip-rule')).toHaveText(RULE_COUNTS);
    await names.getByRole('button', { name: 'Beto', exact: true }).click();
    const toast = page.getByTestId('floor-toast');
    await expect(toast).toContainText(/\d+ mesas pasaron a Beto\./);
    await expect(toast).toContainText(FROM_NOW_BETO);
    for (const label of labels) await expect(tile(page, label)).toContainText('Beto');
    await lockTablet(page);

    await enter(page, 'Ana', '3333');
    await floorDrawn(page);
    await navigation(page).getByRole('button', { name: 'Mi turno' }).click();
    const away = page.getByTestId('mine-handed-away');
    await expect(away).toContainText('Mesas que ya no atiendes');
    await expect(away).toContainText(
      'Las propinas cobradas mientras atendías estas mesas siguen siendo tuyas; las de después son de quien las atiende.',
    );
    for (const label of [first, second]) {
      await expect(
        away.getByTestId('mine-handed-away-row').filter({ hasText: `Mesa ${label} ·` }),
      ).toHaveText(`Mesa ${label} · propina: Beto`);
    }
  });

  test('one table from Mesas: the sheet and the toast say it', async ({ page }) => {
    const [label = ''] = await anaWithTables(page, 1);
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await more(page, label).click();
    const sheet = page.getByRole('dialog', { name: `Mesa ${label}` });
    await sheet.getByRole('button', { name: 'Cambiar mesero' }).click();
    await expect(sheet.getByTestId('tip-rule')).toHaveText(RULE_COUNTS);
    await sheet.getByRole('button', { name: 'Beto', exact: true }).click();
    await expect(page.getByTestId('floor-toast')).toContainText(
      `Mesa ${label} ahora la atiende Beto. ${FROM_NOW_BETO}`,
    );
    await expect(tile(page, label)).toContainText('Beto');
  });
});

test.describe('The rail’s "Mesas" from an open order (#1806, waiter loop r45 nit)', () => {
  test('goes back to Mesas; with an unsent dish it asks as "Volver a las mesas" does and keeps it', async ({
    page,
  }) => {
    // A printer that answers, so "Enviar" goes back to Mesas (design 5.3).
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
    const [label = ''] = await anaWithTables(page, 1);
    const rail = navigation(page).getByRole('button', { name: 'Mesas' });

    // the dish was left unsent: the same question as "Volver a las mesas"
    await tile(page, label).click();
    await orderOpened(page);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await rail.click();
    await expect(page.getByTestId('leave-unsent')).toBeVisible();
    await page.getByRole('button', { name: 'Dejar sin enviar' }).click();
    await floorDrawn(page);
    await expect(tile(page, label)).toContainText('1 sin enviar');

    // sent: one tap, straight to Mesas
    await tile(page, label).click();
    await orderOpened(page);
    await page
      .getByRole('region', { name: 'Pedido', exact: true })
      .getByRole('button', { name: /^Enviar/ })
      .click();
    await floorDrawn(page);
    await tile(page, label).click();
    await orderOpened(page);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await rail.click();
    await floorDrawn(page);
    await expect(page.getByRole('button', { name: 'Volver a las mesas' })).toHaveCount(0);
    await expect(tile(page, label)).toContainText('$40.00');
  });
});
