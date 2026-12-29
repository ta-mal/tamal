import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, floorDrawn, giveOwnTable, pairByLink, tapDish } from './helpers';
import { menu, OWNER, shot, unique } from './r6-helpers';

/**
 * TM-2108 (proposed, recommended default, waiter loop r117): while the waiter is inside another
 * table, Cocina marks a dish of her other table Listo: "Mesa X lista" shows over the order screen
 * with a dot on Mesas, and one tap on "Ver mesa" opens that table. Chromium only. The test has its
 * own tables and dish (archived at the end) and its own kitchen tablet.
 */

const made: string[] = [];
const opened: BrowserContext[] = [];

async function makeKitchenDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

async function kitchenTablet(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  return page;
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

test.describe('a dish Listo is told on any screen (TM-2108)', () => {
  test.setTimeout(170_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false } })
        .catch(() => undefined);
    }
  });

  for (const size of [
    { name: 'tablet 1024x768', width: 1024, height: 768 },
    { name: 'phone 390x844', width: 390, height: 844 },
  ]) {
    test(`${size.name}: Cocina marks Listo while she is inside another table, the line shows and opens the right one`, async ({
      page,
      browser,
      baseURL,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await readyFlow(page, browser, baseURL);
    });
  }

  async function readyFlow(page: Page, browser: Browser, baseURL: string | undefined) {
    const [four, three] = [
      `R${Math.random().toString(36).slice(2, 6)}`,
      `S${Math.random().toString(36).slice(2, 6)}`,
    ];
    await giveOwnTable(page, four);
    await giveOwnTable(page, three);
    const dish = unique('Quesadilla');
    await makeKitchenDish(page, dish);
    // Her sales reach the server on purpose: the kitchen's tablet must see the ticket. Both tables
    // exist only on her tablet, so no other test can occupy them.
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await floorDrawn(page);

    // Ana sends a dish on the first table, then goes inside the second one.
    await tile(page, four).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await floorDrawn(page);
    await tile(page, three).click();
    await expect(page.getByRole('heading', { name: `Mesa ${three}` })).toBeVisible();
    await expect(page.getByTestId('ready-notice')).toHaveCount(0);

    // Cocina marks the whole ticket Listo on another tablet.
    const cook = await kitchenTablet(browser, baseURL);
    const ticket = cook.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(ticket).toHaveCount(1, { timeout: 30_000 });
    await ticket.getByRole('button', { name: /^Listo/ }).click();

    // Inside the other table: the quiet line names the table, with a dot on Mesas.
    const line = page.getByTestId('ready-notice');
    await expect(line).toHaveText(new RegExp(`Mesa ${four} lista`), { timeout: 30_000 });
    await expect(page.getByTestId('nav-ready-dot').first()).toBeAttached();
    await shot(page, 'ready-notice-inside-table');
    // It does not cover the order's buttons.
    const box = await line.boundingBox();
    for (const name of [/^Enviar|Todo enviado/, /Cuenta/]) {
      const button = page.getByRole('button', { name }).first();
      if ((await button.count()) === 0) continue;
      const other = await button.boundingBox();
      if (box === null || other === null) continue;
      const apart =
        box.y + box.height <= other.y ||
        other.y + other.height <= box.y ||
        box.x + box.width <= other.x ||
        other.x + other.width <= box.x;
      expect(apart).toBe(true);
    }

    // One tap opens the right table; the line goes away.
    await line.getByRole('button', { name: 'Ver mesa' }).click();
    await expect(page.getByRole('heading', { name: `Mesa ${four}` })).toBeVisible();
    await expect(page.getByTestId('ready-notice')).toHaveCount(0);
  }
});
