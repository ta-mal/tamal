import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/** TM-743: a manager who may see only some locations (the demo "gerente": `all_locations` false)
 * can still make a dish, for their own location, and the form says so; the owner sees every
 * location and makes dishes for all of them. Names are unique per run: the mock is shared. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openMenu(page: Page, who: 'gerente' | 'dueño'): Promise<void> {
  await signInDemo(page, who);
  const direct = navigation(page).getByRole('button', { name: 'Menú' });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Menú/ })
      .click();
  }
  await expect(page.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
}

async function fillNew(page: Page, name: string, price: string): Promise<void> {
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill(price);
}

const isCreate = (r: { url(): string; method(): string }) =>
  r.url().endsWith('/v1/menu/items') && r.method() === 'POST';

test.describe('a manager limited to one location (TM-743)', () => {
  test('a new dish is made for that location and the form says so', async ({ page }) => {
    await openMenu(page, 'gerente');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    await expect(page.getByText(/Este platillo solo se venderá en /)).toBeVisible();
    const name = unique('Gordita');
    await fillNew(page, name, '40');
    const created = page.waitForRequest(isCreate);
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    const sent = (await created).postDataJSON() as { location_id?: string };
    expect(typeof sent.location_id).toBe('string');
    await expect(page.locator('p[role="status"]')).toContainText(`“${name}” quedó en el menú.`);
  });

  test('a copy of a dish is made for that location too', async ({ page }) => {
    await openMenu(page, 'gerente');
    await page.getByRole('button', { name: /Nuevo platillo/ }).click();
    const name = unique('Huarache');
    await fillNew(page, name, '60');
    await page.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
    await page.getByRole('button', { name: new RegExp(name) }).click();
    // An existing dish's form does not claim anything about where it is sold.
    await expect(page.getByText(/Este platillo solo se venderá en /)).toHaveCount(0);
    const copied = page.waitForRequest(isCreate);
    await page.getByRole('button', { name: 'Duplicar' }).click();
    const sent = (await copied).postDataJSON() as { location_id?: string };
    expect(typeof sent.location_id).toBe('string');
  });
});

test('an account that sees every location makes a dish for all of them (TM-743)', async ({
  page,
}) => {
  await openMenu(page, 'dueño');
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await expect(page.getByText(/Este platillo solo se venderá en /)).toHaveCount(0);
  await fillNew(page, unique('Sincronizada'), '10');
  const created = page.waitForRequest(isCreate);
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  expect(Object.keys((await created).postDataJSON() as object)).not.toContain('location_id');
});
