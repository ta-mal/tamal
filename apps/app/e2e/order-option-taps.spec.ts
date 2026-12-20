import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * Which tap adds a dish that has required options (#1135, design 08 section 1 rule 3): the last
 * required choice, by touch or mouse; never an arrow key; never a group that still takes more.
 * The mock is shared, so every dish and group here has a name no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

const opts = (names: string[]) => names.map((name) => ({ name, price_delta: 0 }));

/** Four dishes ($50.00 each): one required group; two; one of 1 to 3; exactly 2 of 3. */
async function makeDishes(page: Page) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const group = (min: number, max: number, names: string[]) =>
    post(page, '/menu/modifier-groups', {
      name: unique('Grupo'),
      min_select: min,
      max_select: max,
      options: opts(names),
    });
  const tortilla = await group(1, 1, ['Maíz', 'Harina']);
  const salsa = await group(1, 1, ['Verde', 'Roja']);
  const toppings = await group(1, 3, ['Cebolla', 'Cilantro', 'Piña']);
  const pair = await group(2, 2, ['Limón', 'Sal', 'Chile']);
  const names = {
    one: unique('Uno'),
    two: unique('Dos'),
    upTo: unique('Hasta'),
    pair: unique('Par'),
  };
  const dish = (name: string, groups: { id: string }[]) =>
    post(page, '/menu/items', {
      name,
      category_id: first.id,
      price: 5000,
      modifier_group_ids: groups.map((each) => each.id),
    });
  await dish(names.one, [tortilla]);
  await dish(names.two, [tortilla, salsa]);
  await dish(names.upTo, [toppings]);
  await dish(names.pair, [pair]);
  return names;
}

async function start(page: Page) {
  const label = await giveOwnTable(page);
  const names = await makeDishes(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return names;
}

async function open(page: Page, name: string) {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
  return page.getByRole('dialog', { name });
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test.describe('the tap that adds a dish with required options (#1135)', () => {
  test('an arrow key moves through the options and adds nothing', async ({ page }) => {
    const { one } = await start(page);
    const sheet = await open(page, one);
    await sheet.getByLabel(/^Maíz/).focus();
    await page.keyboard.press('ArrowDown');
    await expect(sheet.getByLabel(/^Harina/)).toBeChecked();
    await expect(sheet).toBeVisible();
    // The button then says what it adds, exactly, and adds it.
    const add = sheet.getByRole('button', { name: /^Agregar/ });
    await expect(add).toContainText('$50.00');
    await expect(add).not.toContainText('Aprox.');
    await add.click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Harina');
  });

  test('two required groups: the second choice adds the dish with both', async ({ page }) => {
    const { two } = await start(page);
    const sheet = await open(page, two);
    await sheet.getByLabel(/^Harina/).click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^Elige/ })).toBeVisible();
    await sheet.getByLabel(/^Roja/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Harina');
    await expect(ticket(page)).toContainText('Roja');
  });

  test('a group that takes 1 to 3 keeps "Agregar"', async ({ page }) => {
    const { upTo } = await start(page);
    const sheet = await open(page, upTo);
    await sheet.getByLabel(/^Cebolla/).click();
    await expect(sheet).toBeVisible();
    await sheet.getByLabel(/^Piña/).click();
    await sheet.getByRole('button', { name: /^Agregar/ }).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Cebolla');
    await expect(ticket(page)).toContainText('Piña');
  });

  test('exactly 2 of 3: the second option adds the dish', async ({ page }) => {
    const { pair } = await start(page);
    const sheet = await open(page, pair);
    await sheet.getByLabel(/^Limón/).click();
    await expect(sheet).toBeVisible();
    await sheet.getByLabel(/^Chile/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Limón');
    await expect(ticket(page)).toContainText('Chile');
  });
});
