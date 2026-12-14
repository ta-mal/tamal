import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/** TM-820 follow-ups on the menu editor: a dish in an archived category, where focus lands when
 * a form closes or an option row goes, and the screen-reader text of option errors and of the
 * order of ticked groups. Names are unique per run: the mock is shared. */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function openMenu(page: Page): Promise<void> {
  await signInDemo(page, 'gerente');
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

async function makeDish(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  const category = page.getByLabel('Categoría', { exact: true });
  await category.selectOption({ index: 1 });
  const label = (await category.locator('option:checked').textContent()) ?? '';
  await page.getByLabel('Precio con IVA').fill('50');
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await expect(page.locator('p[role="status"]')).toContainText('quedó en el menú.');
  return label;
}

function dishRow(page: Page) {
  return page.getByRole('list', { name: 'Platillos del menú' }).getByRole('button');
}

/** Searches for the dish so one row is left, and opens it. */
async function openDish(page: Page, name: string): Promise<void> {
  await page.getByLabel('Buscar platillo').fill(name);
  await expect(dishRow(page)).toHaveCount(1);
  await dishRow(page).click();
  await expect(page.getByRole('button', { name: 'Guardar' })).toBeVisible();
}

test('a dish in an archived category shows it, not "Elige una categoría"', async ({ page }) => {
  await openMenu(page);
  const name = unique('Flauta');
  const category = await makeDish(page, name);
  // The category is archived meanwhile: the next list reload no longer holds it active.
  await page.route(
    (url) => url.pathname === '/v1/menu/categories',
    async (route) => {
      try {
        const answer = await route.fetch();
        const list = (await answer.json()) as { items: { name: string }[] };
        list.items = list.items.map((c) => (c.name === category ? { ...c, is_active: false } : c));
        await route.fulfill({ response: answer, json: list });
      } catch {
        // The page closed with this request in flight.
      }
    },
  );
  await page.getByLabel('Buscar platillo').fill(name);
  await expect(dishRow(page)).toHaveCount(1);
  await expect(dishRow(page)).toContainText(category);
  await dishRow(page).click();
  const select = page.getByLabel('Categoría', { exact: true });
  await expect(select.locator('option:checked')).toHaveText(`${category} (archivada)`);
  // It is not offered to other dishes: only this dish's own category is kept in its list.
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await expect(
    page.getByLabel('Categoría', { exact: true }).locator('option', { hasText: '(archivada)' }),
  ).toHaveCount(0);
});

test('focus returns to the list when a dish form closes', async ({ page }) => {
  await openMenu(page);
  const name = unique('Torta');
  await makeDish(page, name);
  await expect(page.getByRole('button', { name: /Nuevo platillo/ }).first()).toBeFocused();

  await openDish(page, name);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dishRow(page)).toBeFocused();

  await openDish(page, name);
  await page.getByLabel('Precio con IVA').fill('55');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('p[role="status"]')).toContainText(`“${name}” se guardó.`);
  await expect(dishRow(page)).toBeFocused();

  await openDish(page, name);
  await page.getByRole('button', { name: 'Archivar' }).click();
  await page.getByRole('button', { name: 'Sí, archivar' }).click();
  await expect(page.locator('p[role="status"]')).toContainText('se archivó.');
  await expect(page.getByRole('button', { name: /Nuevo platillo/ }).first()).toBeFocused();
});

async function openGroups(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole('button', { name: 'Modificadores', exact: true }).click();
  await expect(page.getByRole('button', { name: /Nuevo grupo/ })).toBeVisible();
}

test('removing an option row moves focus to the next row, then to "Agregar opción"', async ({
  page,
}) => {
  await openGroups(page);
  await page.getByRole('button', { name: /Nuevo grupo/ }).click();
  await page.getByLabel('Nombre de la opción 1').fill('Verde');
  await page.getByLabel('Nombre de la opción 2').fill('Roja');
  await page.getByRole('button', { name: /Agregar opción/ }).click();
  await page.getByLabel('Nombre de la opción 3').fill('Negra');
  await page.getByRole('button', { name: 'Quitar la opción 2' }).click();
  await expect(page.getByLabel('Nombre de la opción 2')).toHaveValue('Negra');
  await expect(page.getByLabel('Nombre de la opción 2')).toBeFocused();
  // The last row goes: focus goes to the row before it.
  await page.getByRole('button', { name: 'Quitar la opción 2' }).click();
  await expect(page.getByLabel('Nombre de la opción 1')).toBeFocused();
  // No row left: focus goes to the button that adds one.
  await page.getByRole('button', { name: 'Quitar la opción 1' }).click();
  await expect(page.getByRole('button', { name: /Agregar opción/ })).toBeFocused();
});

test('an option row with an error points to its error text', async ({ page }) => {
  await openGroups(page);
  await page.getByRole('button', { name: /Nuevo grupo/ }).click();
  await page.getByLabel('Nombre del grupo').fill(unique('Salsas'));
  await page.getByLabel('Nombre de la opción 1').fill('Verde');
  // A price with no name: the row is wrong.
  await page.getByLabel('Precio extra de la opción 2').fill('5');
  await page.getByRole('button', { name: 'Crear grupo' }).click();
  const bad = page.getByLabel('Nombre de la opción 2');
  await expect(bad).toHaveAttribute('aria-invalid', 'true');
  await expect(bad).toHaveAccessibleDescription(
    'Cada opción necesita un nombre y, si lleva precio, un monto en pesos.',
  );
  await expect(page.getByLabel('Precio extra de la opción 2')).toHaveAccessibleDescription(
    'Cada opción necesita un nombre y, si lleva precio, un monto en pesos.',
  );
  // A good row has no error to point to beyond the hint of the prices.
  await expect(page.getByLabel('Nombre de la opción 1')).not.toHaveAccessibleDescription(
    /Cada opción necesita/,
  );
});

test('a ticked modifier group tells its order to a screen reader', async ({ page }) => {
  await openGroups(page);
  const first = unique('Punto');
  const second = unique('Extra');
  for (const group of [first, second]) {
    await page.getByRole('button', { name: /Nuevo grupo/ }).click();
    await page.getByLabel('Nombre del grupo').fill(group);
    await page.getByLabel('Nombre de la opción 1').fill('Uno');
    await page.getByLabel('Nombre de la opción 2').fill('Dos');
    await page.getByRole('button', { name: 'Crear grupo' }).click();
    await expect(page.locator('p[role="status"]')).toContainText('quedó creado.');
  }
  await page.getByRole('button', { name: 'Platillos', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await page.getByLabel(new RegExp(second)).check();
  await page.getByLabel(new RegExp(first)).check();
  await expect(page.getByLabel(new RegExp(second))).toHaveAccessibleDescription(
    'Se pregunta en el lugar 1',
  );
  await expect(page.getByLabel(new RegExp(first))).toHaveAccessibleDescription(
    'Se pregunta en el lugar 2',
  );
  await page.getByLabel(new RegExp(second)).uncheck();
  await expect(page.getByLabel(new RegExp(second))).not.toHaveAccessibleDescription(/Se pregunta/);
  await expect(page.getByLabel(new RegExp(first))).toHaveAccessibleDescription(
    'Se pregunta en el lugar 1',
  );
});
