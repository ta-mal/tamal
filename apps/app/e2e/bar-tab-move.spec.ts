import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  pairByLink,
  tapDish,
  typePin,
  unfold,
} from './helpers';

/**
 * #1693 (design 08 section 5.7 row 17): a bar tab (an order with no table) goes to a free table
 * in 3 taps with no PIN, keeping its dishes; an open table is still the join, with its PIN.
 * Every test uses tables of its own (`giveOwnTable`), a tab with its own name, and keeps what it
 * sells on its own tablet (`keepSalesOnTablet`): the mock is shared and never reset.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

// A dish of Cocina, so "Enviar" sends it and a join of it needs a manager. Archived by the menu
// reporter when the test ends (#1172).
async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = unique('Cerveza');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const card = (page: Page, who: string) =>
  page.getByRole('region', { name: 'Sin mesa' }).locator('[data-order-id]', { hasText: who });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** Counts every tap a test makes on the way to a result. */
function tapper() {
  let taps = 0;
  return {
    tap: async (target: Locator) => {
      taps += 1;
      await target.click();
    },
    count: () => taps,
  };
}

/** A tablet with two tables of its own and a Cocina dish; Ana is in. */
async function tablet(page: Page, size?: { width: number; height: number }) {
  const labels = [await giveOwnTable(page), await giveOwnTable(page)] as [string, string];
  const dish = await makeDish(page);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  if (size !== undefined) await page.setViewportSize(size);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  return { labels, dish };
}

/** A named tab at the bar with the dish sent to Cocina, back on Mesas with its card drawn. */
async function barTab(page: Page, dish: string): Promise<string> {
  const who = unique('Don Memo');
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' })
    .click();
  await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
  await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
  await page.keyboard.type(who);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: 'Enviar (1)' }).first().click();
  // The settled floor: the "enviado" notice has come and gone (5 s), so its "Volver a la mesa"
  // never covers the floor's own toast and its "Deshacer".
  const back = page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' });
  await expect(back).toBeVisible();
  await expect(back).toHaveCount(0);
  await keptSalesSettled(page);
  await unfold(page, card(page, who));
  await expect(card(page, who)).toContainText('$40.00');
  return who;
}

/** The order screen of the tab, from its card: "Seguir pedido". */
async function openTab(page: Page, who: string): Promise<void> {
  await card(page, who).click();
  await page
    .getByRole('dialog', { name: `${who} · Para llevar` })
    .getByRole('button', { name: 'Seguir pedido' })
    .click();
  await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
}

for (const [name, size] of [
  ['tablet', undefined],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`a bar tab sits at a free table in 3 taps from Mesas, no PIN, and Deshacer takes it back (${name})`, async ({
    page,
  }) => {
    const { labels, dish } = await tablet(page, size);
    const [free] = labels;
    const who = await barTab(page, dish);
    await expect(tile(page, free)).toContainText('Libre');
    const { tap, count } = tapper();
    await tap(card(page, who));
    const sheet = page.getByRole('dialog', { name: `${who} · Para llevar` });
    await expect(sheet.getByTestId('seat-order')).toBeEnabled();
    await tap(sheet.getByTestId('seat-order'));
    await expect(page.getByTestId('pick-bar')).toContainText(`Toca una mesa libre para ${who}`);
    await expect(tile(page, free)).toHaveClass(/is-pick/);
    await tap(tile(page, free));
    expect(count()).toBe(3);
    const toast = page.getByTestId('floor-toast');
    await expect(toast).toContainText(`${who} pasó a Mesa ${free}.`);
    await expect(page.getByText('Gerente que autoriza')).toHaveCount(0);
    // The tab is the table's now, with its dish and its name; the card is gone from "Sin mesa".
    await expect(tile(page, free)).toContainText('$40.00');
    await expect(tile(page, free)).toContainText(who);
    await expect(card(page, who)).toHaveCount(0);
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(toast).toContainText('Listo, quedó como estaba.');
    await expect(tile(page, free)).toContainText('Libre');
    await unfold(page, card(page, who));
    await expect(card(page, who)).toContainText('$40.00');
  });
}

test('in the order screen "Mover o unir" opens on "Cambiar de mesa" for a bar tab: no PIN', async ({
  page,
}) => {
  const { labels, dish } = await tablet(page);
  const [free] = labels;
  const who = await barTab(page, dish);
  await openTab(page, who);
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  const sheet = page.getByRole('dialog', { name: `${who} · Para llevar` });
  await expect(sheet.locator('[data-mode="move"]')).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: free, exact: true }).click();
  await sheet.getByRole('button', { name: `Mover a Mesa ${free}` }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Mesa ${free}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
});

test('an open table is still the join with a manager PIN; in the pick it does nothing', async ({
  page,
}) => {
  const { labels, dish } = await tablet(page);
  const [taken] = labels;
  // The table first: its own dish, unsent, then back to Mesas.
  await tile(page, taken).click();
  await expect(page.getByRole('heading', { name: `Mesa ${taken}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
  await page.getByRole('button', { name: 'Volver a las mesas' }).first().click();
  await page.getByRole('button', { name: 'Dejar sin enviar' }).click();
  await expect(tile(page, taken)).toContainText('$40.00');
  const who = await barTab(page, dish);

  // "Pasar a una mesa" lifts only free tables: the open one does nothing.
  await card(page, who).click();
  await page
    .getByRole('dialog', { name: `${who} · Para llevar` })
    .getByTestId('seat-order')
    .click();
  await expect(page.getByTestId('pick-bar')).toBeVisible();
  await expect(tile(page, taken)).toHaveClass(/is-blocked/);
  // A taken table is aria-disabled: force the click, it must still do nothing.
  await tile(page, taken).click({ force: true });
  await expect(page.getByTestId('pick-bar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Volver a las mesas' })).toHaveCount(0);
  await page.getByTestId('pick-bar').getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByTestId('pick-bar')).toHaveCount(0);

  // The join: the sent beer needs Marisol's PIN, as before.
  await openTab(page, who);
  await page.getByRole('button', { name: 'Mover o unir' }).click();
  const sheet = page.getByRole('dialog', { name: `${who} · Para llevar` });
  await sheet.getByRole('button', { name: 'Unir cuentas' }).click();
  await sheet.getByRole('button', { name: new RegExp(`Mesa ${taken}`) }).click();
  await expect(sheet).toContainText('un gerente debe autorizarlo con su PIN');
  await sheet.getByRole('button', { name: 'Marisol' }).click();
  await typePin(page, '1111');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Mesa ${taken}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$80.00');
});
