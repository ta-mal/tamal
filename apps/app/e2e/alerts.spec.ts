import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { navigation, openTabletAs, signInDemo } from './shell-helpers';

/**
 * Alertas (#212), against the mock API, which works them out from its own stock, prices, counts and
 * dish costs, with a storeroom of its own per test (`scoped.ts`): the count of 1 December missed $420
 * of bistec, the suadero rose exactly 20 %, avocado and pineapple are under their minimum, and
 * twelve dishes leave less than their goal.
 */
const list = (page: Page) => page.getByRole('list', { name: 'Alertas pendientes' });
const row = (page: Page, name: string | RegExp) =>
  list(page).getByRole('listitem').filter({ hasText: name });
const panel = (page: Page) => page.getByRole('dialog');
const mark = (page: Page, name: string) =>
  page.getByRole('button', { name: `Marcar como vista: ${name}`, exact: true });
const left = (page: Page) => page.locator('.alerts-left');

async function go(page: Page, place: string): Promise<void> {
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: new RegExp(`^${place}`) })
      .click();
  } else {
    await navigation(page)
      .getByRole('button', { name: new RegExp(`^${place}`) })
      .click();
  }
}

async function openAlerts(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await go(page, 'Alertas');
  await expect(left(page)).toHaveText('16 pendientes');
}

for (const [device, width, height] of [
  ['laptop', 1280, 850],
  ['phone', 390, 844],
] as const) {
  test.describe(`Alertas (#212), ${device}`, () => {
    test.use({ viewport: { width, height } });

    test('one row says what happened, its figure and why', async ({ page }) => {
      await openAlerts(page);
      await expect(list(page).getByRole('listitem')).toHaveCount(16);
      await expect(list(page).getByRole('listitem').first()).toHaveText(
        /Faltó en el conteo.*Conteo del 1 dic.*Faltaron \$420\.00, sobre todo Bistec de res\./,
      );
      await expect(row(page, 'Subió de precio')).toHaveText(
        /Suadero.*De \$185\.00 a \$222\.00 por kg, 20% más\. Lo lleva Tacos de suadero\./,
      );
      await expect(row(page, 'Aguacate')).toHaveText(/Hay 700 g\. Tu mínimo es 3\skg\./);
      await expect(row(page, 'Torta de pastor')).toHaveText(
        /Margen bajo.*Deja 50%\. Tu meta es 62%\. Con un precio de \$106\.00 llega a su meta\./,
      );
      const axe = await new AxeBuilder({ page }).include('.inventory').analyze();
      expect(axe.violations).toEqual([]);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide).toBeLessThanOrEqual(0);
    });

    test('marking one as seen moves the keyboard to the next one, and it can be undone', async ({
      page,
    }) => {
      await openAlerts(page);
      await mark(page, 'Suadero').focus();
      await page.keyboard.press('Enter');
      await expect(left(page)).toHaveText('15 pendientes');
      await expect(mark(page, 'Aguacate Hass')).toBeFocused();
      await page.getByText('Ya vistas (1)').click();
      await expect(page.getByText('Solo vuelven a avisarte si el problema empeora.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Suadero/ })).toBeVisible();

      await page.getByRole('button', { name: 'Deshacer' }).click();
      await expect(page.getByText('Alerta pendiente otra vez')).toBeVisible();
      await expect(left(page)).toHaveText('16 pendientes');
      await expect(mark(page, 'Suadero')).toBeVisible();
    });

    test('a row opens the detail: the dishes, seen, and the ingredient itself', async ({
      page,
    }) => {
      await openAlerts(page);
      await row(page, 'Suadero').getByRole('button').first().click();
      await expect(panel(page).getByRole('heading', { name: 'Suadero' })).toBeVisible();
      await expect(panel(page).getByText('Platillos que lo llevan')).toBeVisible();
      await expect(panel(page).getByRole('listitem')).toHaveText(['Tacos de suadero (orden de 3)']);
      const axe = await new AxeBuilder({ page }).include('dialog[open]').analyze();
      expect(axe.violations).toEqual([]);
      await panel(page).getByRole('button', { name: 'Marcar como vista' }).click();
      await expect(panel(page)).toBeHidden();
      await expect(mark(page, 'Aguacate Hass')).toBeFocused();

      await page.getByText('Ya vistas (1)').click();
      await page.getByRole('button', { name: /^Suadero/ }).click();
      await expect(panel(page).getByRole('button', { name: 'Marcar como vista' })).toBeHidden();
      await panel(page).getByRole('button', { name: 'Abrir insumo' }).click();
      await expect(panel(page).getByRole('heading', { name: 'Suadero' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Insumos', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      // it is opened once: coming back to Insumos opens nothing
      await page.keyboard.press('Escape');
      await expect(panel(page)).toBeHidden();
      await page.getByRole('button', { name: 'Conteos', exact: true }).click();
      await page.getByRole('button', { name: 'Insumos', exact: true }).click();
      await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
      await expect(panel(page)).toBeHidden();
    });

    test('a dish opens its recipe and a count opens that count', async ({ page }) => {
      await openAlerts(page);
      await row(page, 'Torta de pastor').getByRole('button').first().click();
      await panel(page).getByRole('button', { name: 'Abrir platillo' }).click();
      await expect(panel(page).getByRole('heading', { name: 'Torta de pastor' })).toBeVisible();
      await page.keyboard.press('Escape');

      await go(page, 'Alertas');
      await row(page, 'Conteo del 1 dic').getByRole('button').first().click();
      await expect(panel(page).getByRole('listitem')).toHaveText([/Bistec de res.*\$420\.00/]);
      await panel(page).getByRole('button', { name: 'Ver conteo' }).click();
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
      await expect(page.getByLabel('Ver el conteo del')).toHaveValue(/.+/);
    });

    test('a seen low stock comes back when nothing is left', async ({ page }) => {
      await openAlerts(page);
      const count = async (kilos: string) => {
        await go(page, 'Inventario');
        await page.getByRole('button', { name: 'Conteos', exact: true }).click();
        await page.getByRole('button', { name: 'Contar', exact: true }).click();
        await page.getByLabel('¿Cuánto hay de Aguacate Hass? En kg').fill(kilos);
        await page.getByRole('button', { name: 'Revisar conteo', exact: true }).click();
        await page.getByRole('button', { name: 'Guardar conteo', exact: true }).click();
        await expect(page.getByText(/^Conteo guardado/).first()).toBeVisible();
        await go(page, 'Alertas');
        await expect(left(page)).toHaveText(/pendientes/);
      };
      await mark(page, 'Aguacate Hass').click();
      await expect(mark(page, 'Aguacate Hass')).toBeHidden();
      await count('0.5');
      await expect(page.getByText('Ya vistas (1)')).toBeVisible();
      await expect(mark(page, 'Aguacate Hass')).toBeHidden();
      await count('0');
      await expect(row(page, 'Aguacate').filter({ hasText: 'Queda poco' })).toHaveText(
        /Hay 0 g\. Tu mínimo es 3\skg\./,
      );
      await expect(page.getByText(/^Ya vistas/)).toBeHidden();
    });
  });
}

test('the navigation says how many wait, and follows what is seen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await signInDemo(page, 'dueño');
  const place = navigation(page).getByRole('button', { name: /^Alertas/ });
  await expect(place).toHaveAccessibleName('Alertas 16 pendientes');
  await place.click();
  await mark(page, 'Suadero').click();
  await expect(place).toHaveAccessibleName('Alertas 15 pendientes');
});

test('loading, a failure with a retry, and nothing pending', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInDemo(page, 'dueño');
  let how: 'fail' | 'empty' = 'fail';
  await page.route('**/v1/alerts?*', async (route) => {
    if (how === 'fail') await route.abort('internetdisconnected');
    else await route.fulfill({ json: { items: [], next_cursor: null } });
  });
  await go(page, 'Alertas');
  await expect(page.getByText('No pudimos cargar las alertas. Revisa tu conexión.')).toBeVisible();
  how = 'empty';
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByRole('heading', { name: 'No hay alertas pendientes' })).toBeVisible();
  await expect(page.getByText(/^Aquí te avisamos si algo se acaba/)).toBeVisible();
  await expect(page.getByText(/^Ya vistas/)).toBeHidden();
});

test('a PIN sees only what ran low, and marks nothing', async ({ page }) => {
  test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
  await openTabletAs(page, 'Marisol', '1111');
  await navigation(page)
    .getByRole('button', { name: /^Alertas/ })
    .click({ timeout: 30_000 });
  await expect(list(page).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('$')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Marcar como vista/ })).toHaveCount(0);
  await row(page, 'Aguacate').getByRole('button').click();
  await expect(panel(page).getByText('Hay 700 g.')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Abrir insumo' })).toHaveCount(0);
});
