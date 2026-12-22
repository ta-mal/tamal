import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * The two buttons under a dish's face, "+ Extras" and "Nota" (#1173, design 08 section 5.2): the
 * tap that chooses an extra or a ready-made note adds the dish; a required group comes first and
 * nothing is added until it is chosen. The mock is shared, so every dish and group here has a
 * name no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** Four dishes ($50.00): plain; with extras; with a required tortilla; with both. */
async function makeDishes(page: Page) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const extras = await post(page, '/menu/modifier-groups', {
    name: unique('Extras'),
    min_select: 0,
    max_select: 3,
    options: [
      { name: 'Extra queso', price_delta: 1500 },
      { name: 'Extra aguacate', price_delta: 2000 },
    ],
  });
  const tortilla = await post(page, '/menu/modifier-groups', {
    name: unique('Tortilla'),
    min_select: 1,
    max_select: 1,
    options: [
      { name: 'Maíz', price_delta: 0 },
      { name: 'Harina', price_delta: 0 },
    ],
  });
  const names = {
    plain: unique('Llano'),
    withExtras: unique('Gringa'),
    required: unique('Obligada'),
    both: unique('Completa'),
  };
  const dish = (name: string, groups: { id: string }[]) =>
    post(page, '/menu/items', {
      name,
      category_id: first.id,
      price: 5000,
      modifier_group_ids: groups.map((each) => each.id),
    });
  await dish(names.plain, []);
  await dish(names.withExtras, [extras]);
  await dish(names.required, [tortilla]);
  await dish(names.both, [tortilla, extras]);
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

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

/** The tile of a dish, found by searching for it. */
async function tile(page: Page, name: string) {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  const face = menu(page).getByRole('button', { name: new RegExp(name) });
  await expect(face).toBeVisible();
  return page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });
}

test.describe('the tile buttons (#1173)', () => {
  test('Nota is on every dish, + Extras only where there are optional groups', async ({ page }) => {
    const { plain, withExtras, required } = await start(page);
    const plainTile = await tile(page, plain);
    await expect(plainTile.getByRole('button', { name: 'Nota' })).toBeVisible();
    await expect(plainTile.getByRole('button', { name: '+ Extras' })).toHaveCount(0);
    const extrasTile = await tile(page, withExtras);
    await expect(extrasTile.getByRole('button', { name: '+ Extras' })).toBeVisible();
    await expect(extrasTile.getByRole('button', { name: 'Nota' })).toBeVisible();
    const requiredTile = await tile(page, required);
    await expect(requiredTile.getByRole('button', { name: '+ Extras' })).toHaveCount(0);
  });

  test('an extra adds the dish with it, then "Otro extra" changes the same line', async ({
    page,
  }) => {
    const { withExtras } = await start(page);
    const box = await tile(page, withExtras);
    await box.getByRole('button', { name: '+ Extras' }).click();
    const sheet = page.getByRole('dialog', { name: withExtras });
    await sheet.getByLabel(/^Extra queso/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Extra queso');
    const toast = page.getByTestId('added-toast');
    await expect(toast).toContainText(`${withExtras} + Extra queso en el pedido`);

    await toast.getByRole('button', { name: 'Otro extra' }).click();
    const again = page.getByRole('dialog', { name: withExtras });
    await again.getByLabel(/^Extra aguacate/).click();
    await expect(again).toBeHidden();
    await expect(ticket(page)).toContainText('Extra queso');
    await expect(ticket(page)).toContainText('Extra aguacate');
    // Still one line: the second extra replaced the unsent one.
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  });

  test('"Otro extra": taking an extra off only marks the sheet', async ({ page }) => {
    const { withExtras } = await start(page);
    const box = await tile(page, withExtras);
    await box.getByRole('button', { name: '+ Extras' }).click();
    await page
      .getByRole('dialog', { name: withExtras })
      .getByLabel(/^Extra queso/)
      .click();
    await page.getByTestId('added-toast').getByRole('button', { name: 'Otro extra' }).click();
    const again = page.getByRole('dialog', { name: withExtras });
    await again.getByLabel(/^Extra queso/).click();
    await expect(again).toBeVisible();
    await expect(ticket(page)).toContainText('Extra queso');
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  });

  test('the notice goes away with its line once it is sent', async ({ page }) => {
    const { withExtras } = await start(page);
    const box = await tile(page, withExtras);
    await box.getByRole('button', { name: '+ Extras' }).click();
    await page
      .getByRole('dialog', { name: withExtras })
      .getByLabel(/^Extra queso/)
      .click();
    const toast = page.getByTestId('added-toast');
    await expect(toast.getByRole('button', { name: 'Otro extra' })).toBeVisible();
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await expect(toast.getByRole('button', { name: 'Otro extra' })).toHaveCount(0);
  });

  test('a ready-made note adds the dish with it', async ({ page }) => {
    const { plain } = await start(page);
    const box = await tile(page, plain);
    await box.getByRole('button', { name: 'Nota' }).click();
    const sheet = page.getByRole('dialog', { name: plain });
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Sin cebolla');
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  });

  test('a typed note ends with "Agregar"', async ({ page }) => {
    const { plain } = await start(page);
    const box = await tile(page, plain);
    await box.getByRole('button', { name: 'Nota' }).click();
    const sheet = page.getByRole('dialog', { name: plain });
    await expect(sheet.getByRole('button', { name: 'Escribe una nota' })).toBeVisible();
    await sheet.getByPlaceholder('Otra indicación').fill('Poca sal');
    await sheet.getByRole('button', { name: 'Agregar' }).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Poca sal');
  });

  test('a required group comes first: the Nota chip adds only after it is chosen', async ({
    page,
  }) => {
    const { required } = await start(page);
    const box = await tile(page, required);
    await box.getByRole('button', { name: 'Nota' }).click();
    const sheet = page.getByRole('dialog', { name: required });
    // The chip before the choice marks the note and adds nothing.
    await sheet.getByRole('button', { name: 'Bien dorado' }).click();
    await expect(sheet).toBeVisible();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(0);
    // The last required choice then adds it, with the note already marked.
    await sheet.getByLabel(/^Maíz/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Maíz');
    await expect(ticket(page)).toContainText('Bien dorado');
  });

  test('a required group, then the extra: the extra adds the dish with both', async ({ page }) => {
    const { both } = await start(page);
    const box = await tile(page, both);
    await box.getByRole('button', { name: '+ Extras' }).click();
    const sheet = page.getByRole('dialog', { name: both });
    // The required group is first, and choosing it adds nothing.
    await sheet.getByLabel(/^Harina/).click();
    await expect(sheet).toBeVisible();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(0);
    await sheet.getByLabel(/^Extra queso/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Harina');
    await expect(ticket(page)).toContainText('Extra queso');
  });

  test('the face still adds the dish as it comes', async ({ page }) => {
    const { plain } = await start(page);
    const box = await tile(page, plain);
    await tapDish(box.locator('.pos-item'));
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  });
});

test.describe('the face of a dish (#1174)', () => {
  test('a plain tap says so and Deshacer takes that one off', async ({ page }) => {
    const { plain } = await start(page);
    const box = await tile(page, plain);
    await tapDish(box.locator('.pos-item'));
    await tapDish(box.locator('.pos-item'));
    const toast = page.getByTestId('added-toast');
    await expect(toast).toContainText(`1 × ${plain} en el pedido`);
    // Both taps are saved before Deshacer is pressed (#1204: the notice must not come back).
    await expect(ticket(page).locator('.pos-tline')).toContainText('2 ×');
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(toast.getByRole('button', { name: 'Deshacer' })).toHaveCount(0);
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
    await expect(ticket(page).locator('.pos-tline')).not.toContainText('2 ×');
  });

  test('Deshacer on a single tap leaves the order without the dish', async ({ page }) => {
    const { plain } = await start(page);
    const box = await tile(page, plain);
    await tapDish(box.locator('.pos-item'));
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(0);
  });

  test('Deshacer after a required choice takes the dish off', async ({ page }) => {
    const { required } = await start(page);
    const box = await tile(page, required);
    await tapDish(box.locator('.pos-item'));
    await page.getByRole('dialog', { name: required }).getByLabel(/^Maíz/).click();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(0);
  });

  test('two quick taps then Deshacer leave one, never none', async ({ page }) => {
    const { plain } = await start(page);
    const face = (await tile(page, plain)).locator('.pos-item');
    await tapDish(face);
    await tapDish(face);
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  });

  test('changing the line takes the Deshacer away', async ({ page }) => {
    const { plain } = await start(page);
    await tapDish((await tile(page, plain)).locator('.pos-item'));
    await ticket(page)
      .getByRole('button', { name: `Cambiar ${plain}` })
      .click();
    await expect(
      page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }),
    ).toHaveCount(0);
  });

  test('a dish with only optional groups adds on the face, with no sheet', async ({ page }) => {
    const { withExtras } = await start(page);
    const box = await tile(page, withExtras);
    await tapDish(box.locator('.pos-item'));
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a required group shows alone and its choice adds the dish', async ({ page }) => {
    const { both } = await start(page);
    const box = await tile(page, both);
    await tapDish(box.locator('.pos-item'));
    const sheet = page.getByRole('dialog', { name: both });
    await expect(sheet.getByLabel(/^Maíz/)).toBeVisible();
    await expect(sheet.getByLabel(/^Extra queso/)).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Cantidad' })).toHaveCount(0);
    await sheet.getByLabel(/^Harina/).click();
    await expect(sheet).toBeHidden();
    await expect(ticket(page)).toContainText('Harina');
    await expect(page.getByTestId('added-toast')).toContainText(`1 × ${both} en el pedido`);
  });
});
