import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Resumen (#1111) against the mock API, which answers the mockup's week: profit
 * $50,650 (+$9,000, +21.6%), sales $186,420, insumos $55,930, margin 70.0%. Read only.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

async function goFinance(page: Page): Promise<void> {
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
    return;
  }
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await page
    .getByRole('dialog', { name: 'Más secciones' })
    .getByRole('button', { name: /^Finanzas/ })
    .click();
}

async function openSummary(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByTestId('profit')).toHaveText('$50,650');
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`resumen at ${name}`, () => {
    test.use({ viewport: size });

    test('shows the profit and the three figures, with no horizontal scroll', async ({ page }) => {
      await openSummary(page);
      await expect(page.getByText('Ganaste', { exact: true })).toBeVisible();
      await expect(page.getByText('+$9,000 más que la semana pasada · +21.6%')).toBeVisible();
      await expect(page.getByText('$186,420')).toBeVisible();
      await expect(page.getByText('$55,930')).toBeVisible();
      await expect(page.getByText('70.0%')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const hero = await page.locator('.finance-hero').boundingBox();
      const figure = await page.locator('.finance-figure').first().boundingBox();
      if (hero === null || figure === null) throw new Error('missing boxes');
      // two columns from a laptop up: the figures sit beside the hero; one column on a phone
      if (name === 'laptop') expect(figure.x).toBeGreaterThan(hero.x + hero.width - 1);
      else expect(figure.y).toBeGreaterThan(hero.y + hero.height - 1);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/resumen-${name}.png`, fullPage: true });
    });

    test('is axe clean', async ({ page }) => {
      await openSummary(page);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    });
  });
}

test('the tabs share the period and the branch; Desglose is a placeholder', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSummary(page);
  const week = page.getByRole('group', { name: 'Periodo' }).getByRole('button', { name: 'Semana' });
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
  await page
    .getByRole('group', { name: 'Periodo' })
    .getByRole('button', { name: 'Mes', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByText('Pronto: el desglose completo')).toBeVisible();
  await page.getByRole('tab', { name: 'Resumen' }).click();
  await expect(
    page.getByRole('group', { name: 'Periodo' }).getByRole('button', { name: 'Mes', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Sucursal')).toHaveValue('');
});

test('an error says so and retrying loads it', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/reports/dashboard*', async (route) => {
    if (fail)
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
      });
    else await route.continue();
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('alert')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByTestId('profit')).toHaveText('$50,650');
});

test('no sales says so', async ({ page }) => {
  await page.route('**/v1/reports/dashboard*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as {
      net_sales: { value: number };
      tickets: { value: number };
    };
    body.net_sales.value = 0;
    body.tickets.value = 0;
    await route.fulfill({ response: res, json: body });
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByText('Aún no hay ventas esta semana')).toBeVisible();
});

test('shows a skeleton while loading and a chip when offline', async ({ page, context }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/v1/reports/dashboard*', async (route) => {
    await gate;
    await route.continue();
  });
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByRole('status', { name: 'Cargando el resumen…' })).toBeVisible();
  release();
  await expect(page.getByTestId('profit')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Sin internet: se muestra lo último que se cargó')).toBeVisible();
});
