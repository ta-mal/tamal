import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Tu resumen (#214), against the mock API. Screenshots go where SHOTS says (not
 * committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const profit = (page: Page) => page.getByTestId('daily-profit');
const entry = (page: Page) => page.getByRole('button', { name: /^Tu resumen del martes/ });
const heading = (page: Page) => page.getByRole('heading', { name: 'Tu resumen del martes' });

test.beforeEach(async ({ page }) => {
  // a Wednesday: yesterday is Tuesday 1 December
  await page.clock.setFixedTime(new Date('2026-12-02T12:00:00-06:00'));
});

async function openFinance(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  } else await navigation(page).getByRole('button', { name: 'Finanzas', exact: true }).click();
  await expect(page.getByTestId('profit')).toBeVisible();
}

for (const [device, width, height] of [
  ['laptop', 1280, 850],
  ['phone', 390, 844],
  ['small phone', 360, 740],
] as const) {
  test.describe(`Tu resumen (#214), ${device}`, () => {
    test.use({ viewport: { width, height } });

    test('one tap tells the last day, and Finanzas opens on it', async ({ page }) => {
      await openFinance(page);
      await entry(page).click();
      await expect(heading(page)).toBeFocused();
      await expect(profit(page)).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
      const seen = await new AxeBuilder({ page }).include('.finance').analyze();
      expect(seen.violations).toEqual([]);
      if (SHOTS !== undefined) {
        await page.screenshot({ path: `${SHOTS}/resumen-${width}.png`, fullPage: true });
      }

      const week = page.getByRole('region', { name: 'Ventas de los últimos 7 días' });
      await expect(week.getByRole('button')).toHaveCount(7);
      await week.getByRole('button', { name: /^lun 30 de noviembre/ }).focus();
      await page.keyboard.press('Enter');
      await expect(week.getByRole('status')).toContainText('Lunes 30 de noviembre');

      await page.getByRole('button', { name: 'Ver en Finanzas' }).click();
      // that the figures are the same is checked on the real API: the mock's total is one fixed week
      await expect(page.getByTestId('profit')).toBeVisible();
      await expect(page).toHaveURL(/desde=2026-12-01&hasta=2026-12-01$/);
    });
  });
}

test('the message is seen before it leaves, and Atrás returns to Resumen', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium grants the clipboard');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFinance(page);
  await entry(page).click();
  await page.getByRole('button', { name: 'Compartir' }).click();
  const sheet = page.getByRole('dialog', { name: 'Compartir' });
  const text = (await sheet.getByRole('region', { name: 'Mensaje' }).textContent()) ?? '';
  expect(text).toContain('martes 1 de diciembre');
  expect(text).toContain(`Utilidad de operación: ${(await profit(page).textContent()) ?? '-'}`);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/compartir.png` });
  await expect(sheet.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute(
    'href',
    `https://wa.me/?text=${encodeURIComponent(text)}`,
  );
  await sheet.getByRole('button', { name: 'Copiar texto' }).click();
  await expect(sheet).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await page.getByRole('button', { name: 'Finanzas', exact: true }).last().click();
  await expect(entry(page)).toBeVisible();
});

test('a day without sales has no summary: the last one with sales is offered', async ({ page }) => {
  await page.route('**/v1/finance/income-statement?*', async (route) => {
    const real = await route.fetch();
    const body = (await real.json()) as { periods: { start: string; lines: object }[] };
    for (const p of body.periods) {
      if (p.start === '2026-12-01') p.lines = { ...p.lines, net_sales: 0 };
    }
    await route.fulfill({ response: real, json: body });
  });
  await openFinance(page);
  const shut = page.getByRole('button', { name: /^Ayer no hubo ventas/ });
  await expect(shut).toContainText('Tu último resumen es del lunes 30 de noviembre.');
  await shut.click();
  await expect(page.getByRole('heading', { name: 'Tu resumen del lunes' })).toBeVisible();
});

test('what fails beside the figures is said, and the figures stay', async ({ page }) => {
  await page.route('**/v1/alerts?*', (route) => route.abort('internetdisconnected'));
  await openFinance(page);
  await entry(page).click();
  await expect(profit(page)).toBeVisible();
  await expect(page.getByText(/^No pudimos cargar las sucursales/)).toBeVisible();
});

test('a loss and several branches: the worst first, each with its own figures', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 1700 });
  const other = '00000000-0000-4000-8000-0000000000aa';
  await page.route('**/v1/locations*', async (route) => {
    const body = (await (await route.fetch()).json()) as { items: { id: string }[] };
    const [first] = body.items;
    await route.fulfill({
      json: { ...body, items: [first, { ...first, id: other, name: 'Polanco' }] },
    });
  });
  await page.route('**/v1/me', async (route) => {
    const me = (await (await route.fetch()).json()) as { locations: object[] };
    const [first] = me.locations;
    await route.fulfill({
      json: { ...me, locations: [first, { ...first, id: other, name: 'Polanco' }] },
    });
  });
  await page.route('**/v1/finance/income-statement?*', async (route) => {
    const real = await route.fetch();
    const body = (await real.json()) as {
      total: { lines: object };
      periods: { start: string; lines: object }[];
    };
    const branch = route.request().url().includes(other);
    body.total.lines = {
      ...body.total.lines,
      ...(branch
        ? { net_sales: 942_000, net_profit: -44_000 }
        : { net_sales: 348_000, net_profit: -108_000 }),
    };
    for (const p of body.periods) {
      if (p.start !== '2026-12-01') continue;
      p.lines = {
        ...p.lines,
        net_sales: 1_290_000,
        cost_of_goods: 440_000,
        waste_value: 38_000,
        inventory_shortage: 0,
        gross_profit: 812_000,
        payroll: 600_000,
        expenses: 330_000,
        card_fees: 34_000,
        net_profit: -152_000,
      };
    }
    await route.fulfill({ response: real, json: body });
  });
  await openFinance(page);
  await entry(page).click();
  await expect(profit(page)).toHaveText('$1,520');
  await expect(page.getByTestId('daily-pieces').getByRole('listitem')).toHaveText([
    'Vendiste$12,900',
    'Insumos y merma$4,780',
    'Nómina, gastos y comisiones$9,640',
    'Te faltó$1,520',
  ]);
  const places = page.getByRole('region', { name: 'Por sucursal' }).getByRole('listitem');
  await expect(places).toHaveCount(2);
  await expect(places.last()).toHaveText('PolancoVendió $9,420Pérdida$440');
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/perdida.png` });
});
