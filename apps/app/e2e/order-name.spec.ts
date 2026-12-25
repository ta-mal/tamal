import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import {
  closeSheet,
  enter,
  firstDishSaved,
  keepSalesOnTablet,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
  unfold,
} from './helpers';

/**
 * The optional name of an order with no table (#1246, D5), against the mock API: skipping it
 * costs nothing, one tap on "Nombre (opcional)" and typing names the order, the name shows on
 * the order's header, its card under "Sin mesa" and its bill, it can be changed, and a second
 * tablet sees it. Every test makes its own dish and gives its orders names no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

/**
 * Takes the dish off the shared menu again: what a test adds there, it removes. Best effort: the
 * page may be gone when a test failed, and the menu reporter archives the dishes of a test too.
 */
async function removeDish(page: Page, id: string): Promise<void> {
  await page.request
    .patch(`/v1/menu/items/${id}`, {
      headers: OWNER,
      data: { is_active: false },
      timeout: 5_000,
    })
    .catch(() => undefined);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sinMesa = (page: Page) => page.getByRole('region', { name: 'Sin mesa' });

async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

/** The floor of a tablet of its own; `push` lets what it sells reach the shared mock. */
async function tablet(page: Page, push = false): Promise<void> {
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
}

async function startTakeout(page: Page): Promise<void> {
  await page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' })
    .click();
  await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
}

const opened: BrowserContext[] = [];

test.describe('the name of an order with no table (#1246)', () => {
  test.setTimeout(120_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('skipping it costs nothing: no tap, no sheet, and Enviar works', async ({ page }) => {
    const dish = unique('Agua');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);
      await startTakeout(page);
      // The chip is there, and nothing asks for it.
      await expect(page.getByRole('button', { name: 'Nombre (opcional)' })).toBeVisible();
      await addDish(page, dish);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
      await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
      await leaveOrder(page);
      await unfold(page, sinMesa(page).locator('[data-order-id]', { hasText: 'Para llevar' }));
    } finally {
      await removeDish(page, id);
    }
  });

  test('one tap and typing names it: header, card and bill say it, and it can be changed or cleared', async ({
    page,
  }) => {
    const dish = unique('Agua');
    const who = unique('Ana');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);
      await startTakeout(page);
      // Before the first dish: one tap on the chip, typing, Enter.
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
      await page.keyboard.type(who);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      await addDish(page, dish);
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      // The bill of the order says it.
      await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
      await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
      await expect(page.getByRole('dialog', { name: 'Cuenta', exact: true })).toContainText(
        `${who} · Para llevar`,
      );
      await closeSheet(page.getByRole('dialog', { name: 'Cuenta', exact: true }));
      await leaveOrder(page);
      // Its card under Sin mesa.
      const card = sinMesa(page).locator('[data-order-id]', { hasText: who });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('Para llevar');
      await unfold(page, card);
      // Changed later: one tap on "Cambiar nombre".
      await card.click();
      await page.getByRole('button', { name: 'Seguir pedido' }).click();
      // #1341: the chip moves when the order is drawn; a tap before that is lost.
      await orderOpened(page);
      const next = unique('Beto');
      await page.getByRole('button', { name: 'Cambiar nombre' }).click();
      await page.getByRole('textbox', { name: 'Nombre' }).fill(next);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: `${next} · Para llevar` })).toBeVisible();
      // A quick name is one tap, and clearing it brings the plain title back.
      await page.getByRole('button', { name: 'Cambiar nombre' }).click();
      await page.getByRole('button', { name: 'Barra 2' }).click();
      await expect(page.getByRole('heading', { name: 'Barra 2 · Para llevar' })).toBeVisible();
      await page.getByRole('button', { name: 'Cambiar nombre' }).click();
      await page.getByRole('button', { name: 'Quitar nombre' }).click();
      await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Nombre (opcional)' })).toBeVisible();
    } finally {
      await removeDish(page, id);
    }
  });

  test('a name too long is cut at 40 by the field, and a name given after the first dish is kept', async ({
    page,
  }) => {
    const dish = unique('Agua');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);
      await startTakeout(page);
      await addDish(page, dish);
      // #1491: the chip moves when the first dish has made the order; a tap before that is lost.
      await firstDishSaved(page);
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
      await page.keyboard.type('x'.repeat(60));
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toHaveValue('x'.repeat(40));
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', { name: `${'x'.repeat(40)} · Para llevar` }),
      ).toBeVisible();
      // A table order has no chip: the table is its name.
      await leaveOrder(page);
    } finally {
      await removeDish(page, id);
    }
  });

  test('a second tablet sees the name', async ({ page, browser, baseURL }) => {
    const dish = unique('Agua');
    const who = unique('Lupe');
    const id = await makeDish(page, dish);
    try {
      await tablet(page, true);
      await startTakeout(page);
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
      await page.keyboard.type(who);
      await page.keyboard.press('Enter');
      await addDish(page, dish);
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      await leaveOrder(page);

      const other = await second(browser, baseURL);
      await expect(sinMesa(other).locator('[data-order-id]', { hasText: who })).toHaveCount(1, {
        timeout: 45_000,
      });
    } finally {
      await removeDish(page, id);
    }
  });
});

/** A tablet of its own, signed in as Ana, that pulls what the server holds. */
async function second(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
  });
  opened.push(context);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  return page;
}
