import { expect, type Page } from '@playwright/test';
import { test } from './base';
import {
  addedNoticeGone,
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1922 (waiter loop r74, proposed "liberar-mesa"): a table opened by mistake goes back to free.
 * Taking off its only unsent dish frees it at once (1 tap: "Quitar"), with "Mesa N liberada ·
 * Deshacer" for 5 s; the table's "..." menu frees an empty one the waiter set guests on. Against
 * the shared mock: each test has its own tables (`giveOwnTable`) and its own dish, archived when
 * it ends by the menu reporter (#1172).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const name = unique('Corona');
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
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const released = (page: Page) => page.getByTestId('released-toast').locator('.pos-toast');
const back = (page: Page) => page.getByRole('button', { name: 'Volver a las mesas' });
/** The line's trash: the one tap that takes the dish back. */
const quitar = (page: Page, dish: string) =>
  ticket(page).getByRole('button', { name: `Quitar ${dish}` });

async function tablet(page: Page): Promise<{ label: string; dish: string }> {
  const label = await giveOwnTable(page);
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  return { label, dish };
}

/** Opens the table and adds the dish once; ends with the dish's line settled on the ticket. */
async function addOne(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$40.00');
  await addedNoticeGone(page, dish);
}

test.describe('a table opened by mistake goes back to free (#1922)', () => {
  test('taking off its only dish frees the table with 1 tap, and Mesas shows it Libre', async ({
    page,
  }) => {
    const { label, dish } = await tablet(page);
    await addOne(page, label, dish);
    // The one tap.
    await quitar(page, dish).click();
    await expect(released(page)).toContainText(`Mesa ${label} liberada`);
    // Still on the table, which is free again: a dish tapped now would open a new bill.
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await expect(page.locator('.pos-order-head .pos-folio')).toHaveCount(0);
    await back(page).click();
    await expect(back(page)).toHaveCount(0);
    await keptSalesSettled(page);
    await expect(tile(page, label)).toContainText('Libre');
  });

  test('Deshacer puts the dish back on the table and opens it', async ({ page }) => {
    const { label, dish } = await tablet(page);
    await addOne(page, label, dish);
    await quitar(page, dish).click();
    await expect(released(page)).toContainText(`Mesa ${label} liberada`);
    await released(page).getByRole('button', { name: 'Deshacer' }).click();
    await expect(released(page)).toHaveCount(0);
    await expect(page.locator('.pos-order-head .pos-folio')).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await expect(ticket(page).getByText(dish)).toBeVisible();
  });

  test('a dish tapped while the trash saves goes on a new bill the screen shows, once', async ({
    page,
  }) => {
    const { label, dish } = await tablet(page);
    await addOne(page, label, dish);
    // The trash and the dish in one go, before the trash is saved: the swap of a wrong dish.
    const trash = await quitar(page, dish).elementHandle();
    const face = await menu(page)
      .getByRole('button', { name: new RegExp(dish) })
      .elementHandle();
    await page.evaluate(
      ([a, b]) => {
        (a as HTMLElement).click();
        (b as HTMLElement).click();
      },
      [trash, face],
    );
    await expect(page.locator('.pos-order-head .pos-folio')).toBeVisible();
    await expect(ticket(page).getByRole('button', { name: `Quitar ${dish}` })).toHaveCount(1);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    // The table is taken again: nothing to undo, and no "liberada" notice over the new bill.
    await expect(released(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  });

  test('guests counted keep the table open; "Liberar mesa" on its menu frees it', async ({
    page,
  }) => {
    const { label, dish } = await tablet(page);
    await tile(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    await page
      .getByRole('group', { name: '¿Cuántas personas?' })
      .getByRole('button', { name: '2 personas' })
      .click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await addedNoticeGone(page, dish);
    await quitar(page, dish).click();
    await expect(page.getByText('El pedido está vacío')).toBeVisible();
    // The waiter seated people on purpose: the bill stays, and no "liberada" notice.
    await expect(released(page)).toHaveCount(0);
    await back(page).click();
    await expect(back(page)).toHaveCount(0);
    await keptSalesSettled(page);
    await expect(tile(page, label)).not.toContainText('Libre');
    await page.getByRole('button', { name: `Acciones de Mesa ${label}` }).click();
    const actions = page.getByRole('dialog', { name: `Mesa ${label}` });
    await actions.getByRole('button', { name: 'Liberar mesa' }).click();
    await expect(page.getByText(`Mesa ${label} liberada.`)).toBeVisible();
    await expect(tile(page, label)).toContainText('Libre');
  });
});
