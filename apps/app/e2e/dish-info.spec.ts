import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * #1544: a guest asks "¿trae cacahuate?". On a phone, the waiter searches the allergen and finds
 * the dishes that say they have it (with a line saying only those show), taps a dish's "i" and
 * reads what it has and its allergens; a dish the restaurant has not filled in says so plainly;
 * an allergen no dish mentions never reads as a spelling mistake. The mock is shared and never
 * reset: the dishes here have names of their own and are archived at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const tag = () => Math.random().toString(36).slice(2, 7);

async function makeDish(page: Page, data: Record<string, unknown>): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { category_id: first.id, price: 9500, ...data },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog');
const tile = (page: Page, dish: string) =>
  menu(page).locator('.pos-tile', { has: page.locator('b', { hasText: dish }) });

const opened: BrowserContext[] = [];

/** A phone of its own, paired, signed in as Ana, on an open order of a table only it has. */
async function phone(
  browser: Browser,
  baseURL: string | undefined,
  viewport = { width: 390, height: 844 },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport,
    hasTouch: true,
  });
  opened.push(context);
  const page = await context.newPage();
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return page;
}

async function search(page: Page, text: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(text);
}

test.describe('what a dish has and its allergens (#1544)', () => {
  test.setTimeout(150_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('"cacahuate" finds the dish, its "i" shows the allergens, and no data says so', async ({
    page,
    browser,
    baseURL,
  }) => {
    const mole = `Mole ${tag()}`;
    const plain = `Enchiladas ${tag()}`;
    const ids = [
      await makeDish(page, {
        name: mole,
        description: 'Pollo en mole poblano con ajonjolí tostado',
        allergens: ['peanut', 'sesame'],
      }),
      await makeDish(page, { name: plain, description: 'Tortillas con salsa verde y queso' }),
    ];
    try {
      const a = await phone(browser, baseURL);

      await search(a, 'cacahuate');
      await expect(tile(a, mole)).toBeVisible();
      await expect(a.getByTestId('allergen-search-note')).toContainText(
        'Solo salen los platillos que lo mencionan',
      );
      await expect(tile(a, plain)).toHaveCount(0);

      await tile(a, mole).getByRole('button', { name: 'Qué lleva' }).click();
      await expect(sheet(a)).toContainText(`Qué lleva: ${mole}`);
      await expect(sheet(a)).toContainText('Pollo en mole poblano con ajonjolí tostado');
      await expect(sheet(a).locator('.pos-allergen')).toHaveText(['Cacahuate', 'Ajonjolí']);
      await expect(sheet(a)).not.toContainText('Sin información de alérgenos');
      await sheet(a).getByRole('button', { name: 'Cerrar' }).click();
      await expect(sheet(a)).toHaveCount(0);

      await search(a, plain);
      await expect(tile(a, plain)).toBeVisible();
      await expect(a.getByTestId('allergen-search-note')).toHaveCount(0);
      await tile(a, plain).getByRole('button', { name: 'Qué lleva' }).click();
      await expect(sheet(a)).toContainText('Tortillas con salsa verde y queso');
      await expect(sheet(a)).toContainText('Sin información de alérgenos; pregunta en cocina.');
      // "Agregar al pedido" adds it as the face would; the order shows it.
      await sheet(a).getByRole('button', { name: 'Agregar al pedido' }).click();
      await expect(sheet(a)).toHaveCount(0);
      await expect(a.locator('.pos-ticket')).toContainText(plain);
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('an allergen no dish mentions never asks to check the spelling', async ({
    browser,
    baseURL,
  }) => {
    const a = await phone(browser, baseURL);
    await search(a, 'mostaza');
    await expect(menu(a).locator('.pos-empty')).toContainText('Ningún platillo menciona “mostaza”');
    await expect(menu(a).locator('.pos-empty')).toContainText('pregunta en cocina');
    await expect(menu(a).locator('.pos-empty')).not.toContainText('Revisa cómo está escrito');
    await search(a, 'zzqx');
    await expect(menu(a).locator('.pos-empty')).toContainText('Revisa cómo está escrito');
  });

  // Review of #1548: on a phone the "i" sits over the name's row, never over Nota or "...", and
  // keeps a target the thumb can hit.
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ]) {
    test(`the "i" never covers a tile's buttons at ${viewport.width}x${viewport.height}`, async ({
      page,
      browser,
      baseURL,
    }) => {
      // A one-line name: the shortest name row, where the "i" could reach into the buttons.
      const short = `Té ${tag()}`;
      const id = await makeDish(page, { name: short });
      try {
        const a = await phone(browser, baseURL, viewport);
        await search(a, short);
        const card = tile(a, short);
        await expect(card.locator('.pos-tile-acts')).toBeVisible();
        await expect(card.locator('.pos-tile-info')).toBeVisible();
        const info = await card.locator('.pos-tile-info').boundingBox();
        const acts = await card.locator('.pos-tile-acts').boundingBox();
        expect(info).not.toBeNull();
        expect(acts).not.toBeNull();
        if (info === null || acts === null) return;
        expect(info.y + info.height).toBeLessThanOrEqual(acts.y + 0.5);
        // Proposed design departure: as tall as the name's row (28 px at least), 56 px wide.
        expect(info.height).toBeGreaterThanOrEqual(27.5);
        expect(info.width).toBeGreaterThanOrEqual(48);
      } finally {
        await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
      }
    });
  }
});
