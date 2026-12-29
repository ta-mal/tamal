import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  lockTablet,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';
import { addWaiter, giveUp, makeDish, OWNER, ownTeam } from './team';

/**
 * TM-1985 (waiter loop r94): a strip that scrolls sideways (the manager's waiter chips, the
 * areas, the category tabs) must never make the page itself wider than the screen. The chips'
 * visually hidden words (`.pos-sr`, absolute) used to escape the strip's clip and stretch the
 * document: with six waiters a 390 px phone got a 1,511 px page, "Más" opened half off-screen
 * and "Ventas de hoy" could not be tapped. One manager with six waiters holding a table each and
 * a long list of categories, at a phone and at a 1024 px tablet, on Mesas, the order and Cocina.
 * The tablet's own download gets the extra categories (nothing is added to the shared mock); the
 * test has its own team and gives it up.
 */

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 1024, height: 768 };
const EXTRA_CATEGORIES = 14;
const NEW_WAITERS = [
  { name: 'Pepe', pin: '5551' },
  { name: 'Lola', pin: '5552' },
  { name: 'Toño', pin: '5553' },
  { name: 'Nacho', pin: '5554' },
];

/** The tablet's download gets `count` more categories with a dish each (long names, one row). */
async function giveLongCategoryList(page: Page, count: number): Promise<void> {
  await page.addInitScript((extra) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        menu_categories: Record<string, unknown>[];
        menu_items: Record<string, unknown>[];
      };
      const [dish] = body.menu_items;
      if (dish === undefined) return response;
      for (let n = 0; n < extra; n += 1) {
        const id = crypto.randomUUID();
        body.menu_categories.push({
          id,
          name: `Categoría larga número ${String(n + 1)}`,
          parent_id: null,
          sort_order: 1000 + n,
          is_active: true,
          target_food_cost_pct: null,
          version: 1,
        });
        body.menu_items.push({
          ...dish,
          id: crypto.randomUUID(),
          category_id: id,
          name: `Platillo de relleno ${String(n + 1)}`,
        });
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, count);
}

/** The page is no wider than the screen: nothing sideways to pan, nothing laid out wider. */
async function fits(page: Page, where: string): Promise<void> {
  const { scroll, inner } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(
    scroll,
    `${where}: the page is ${String(scroll)} px wide on a ${String(inner)} px screen`,
  ).toBeLessThanOrEqual(inner);
}

/** A place of the navigation: on a phone the bar holds only some, the rest are behind "Más". */
async function goTo(page: Page, place: string, phone: boolean): Promise<void> {
  const bar = navigation(page);
  if (phone && place !== 'Mesas') {
    await bar.getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: new RegExp(`^${place}`) })
      .click();
    return;
  }
  await bar.getByRole('button', { name: place, exact: true }).click();
}

/** Each of the six holds one table with a dish nobody sent, then the tablet locks. */
async function sixHoldATable(
  page: Page,
  who: readonly { name: string; pin: string }[],
  tables: readonly string[],
  dish: string,
): Promise<void> {
  for (const [at, person] of who.entries()) {
    await enter(page, person.name, person.pin);
    await floorDrawn(page);
    const label = tables[at] as string;
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
      })
      .click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await leaveOrder(page);
    await floorDrawn(page);
    await lockTablet(page);
  }
}

test('six waiters on the strip and a long category list never widen the page', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const scope = await ownTeam(context);
  const added: string[] = [];
  let dishId: string | null = null;
  try {
    for (const person of NEW_WAITERS)
      added.push(await addWaiter(page, scope, person.name, person.pin));
    const who = [{ name: 'Ana', pin: '3333' }, { name: 'Beto', pin: '2222' }, ...NEW_WAITERS];
    const tables: string[] = [];
    for (let n = 0; n < who.length; n += 1) tables.push(await giveOwnTable(page));
    await giveLongCategoryList(page, EXTRA_CATEGORIES);
    const made = await makeDish(page);
    dishId = made.id;
    const dish = made.name;
    await keepSalesOnTablet(page);
    await page.setViewportSize(TABLET);
    await pairByLink(page);

    await sixHoldATable(page, who, tables, dish);

    await enter(page, 'Marisol', '1111');
    await floorDrawn(page);
    const strip = page.getByRole('group', { name: 'Esperas por mesero' });
    await expect(strip).toBeVisible();
    await expect(strip.getByTestId('waiter-chip')).toHaveCount(6, { timeout: 30_000 });

    for (const size of [TABLET, PHONE]) {
      const phone = size === PHONE;
      const at = `${String(size.width)}x${String(size.height)}`;
      await page.setViewportSize(size);
      await goTo(page, 'Mesas', phone);
      await floorDrawn(page);
      await fits(page, `Mesas at ${at}`);

      // The order screen (the long category tabs live here).
      await page
        .locator('.pos-table', {
          has: page.locator('.pos-table-label', {
            hasText: new RegExp(`(^|\\s)${tables[0] as string}$`),
          }),
        })
        .click();
      await expect(page.getByRole('region', { name: 'Menú', exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Categorías' })).toBeVisible();
      await fits(page, `the order at ${at}`);
      await leaveOrder(page);
      await floorDrawn(page);

      await goTo(page, 'Cocina', phone);
      await expect(page.getByTestId('cocina')).toBeVisible();
      await fits(page, `Cocina at ${at}`);
      await goTo(page, 'Mesas', phone);
      await floorDrawn(page);
    }

    // On the phone "Más" opens whole inside the screen and "Ventas de hoy" loads.
    await page.setViewportSize(PHONE);
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    const sheet = page.getByRole('dialog', { name: 'Más secciones' });
    await expect(sheet).toBeVisible();
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox();
        return box !== null && box.x >= 0 && box.x + box.width <= PHONE.width;
      })
      .toBe(true);
    await sheet.getByRole('button', { name: /^Ventas de hoy/ }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Ventas de hoy', level: 2 })).toBeVisible();
    await fits(page, 'Ventas de hoy at 390x844');
  } finally {
    if (dishId !== null) await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
    for (const id of added) await giveUp(page, scope, id);
  }
});
