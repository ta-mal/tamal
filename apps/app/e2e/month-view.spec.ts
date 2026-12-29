import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, type Route, test } from './base';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Gastos y nómina › Resumen mensual (#1118) against the mock API. The mock has one branch
 * (Centro, payroll of 23-29 Nov only), so the Norte / Plaza case routes the lists through the
 * browser. The mock keeps no memory of a create: the screen shows the API's own answer.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

// The clock is the file's: the same business day for every test (the mock's demo day, 2026-12-01).
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function openMonth(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) await direct.click();
  else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  }
  const sections = navigation(page).getByRole('group', { name: 'Secciones de Finanzas' });
  if ((await sections.count()) > 0)
    await sections.getByRole('button', { name: 'Gastos y nómina' }).click();
  else await page.getByRole('button', { name: 'Gastos y nómina' }).click();
  await page.getByRole('tab', { name: 'Resumen mensual' }).click();
  await expect(page.getByRole('heading', { name: 'Diciembre 2026' })).toBeVisible();
}

const settled = (sheet: ReturnType<Page['getByRole']>) =>
  sheet.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)));

/** The whole month in one picture: the app scrolls inside its frame, so give it the height. */
async function tall(page: Page, path: string): Promise<void> {
  const size = page.viewportSize();
  if (size === null) return;
  await page.setViewportSize({ width: size.width, height: 1900 });
  await page.screenshot({ path });
  await page.setViewportSize(size);
}

const noPageScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

interface Items {
  items: Record<string, unknown>[];
}
type Rewrite = (items: Record<string, unknown>[]) => Record<string, unknown>[];
/** Null when the test is already over (the page may still ask once more as it closes). */
const json = async (route: Route): Promise<Items | null> => {
  try {
    const body = (await (await route.fetch()).json()) as Items;
    return Array.isArray(body.items) ? body : null;
  } catch {
    return null;
  }
};

/**
 * The mock keeps no memory of a create, and the screen reads the lists again after a save: what was
 * created is remembered here and added to the lists that come back (after `rewrite`, if given).
 */
async function remember(page: Page, rewrite: { payroll?: Rewrite; costs?: Rewrite } = {}) {
  for (const [url, key] of [
    ['**/v1/finance/payroll', 'payroll'],
    ['**/v1/finance/recurring-expenses', 'costs'],
  ] as const) {
    const created: unknown[] = [];
    await page.route(url, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const res = await route.fetch().catch(() => null);
      if (res === null) return;
      created.push(await res.json());
      return route.fulfill({ response: res });
    });
    await page.route(`${url}?*`, async (route) => {
      const body = await json(route);
      if (body === null) return;
      const base = rewrite[key]?.(body.items) ?? body.items;
      return route.fulfill({ json: { ...body, items: [...base, ...created] } });
    });
  }
}

/** Centro, Norte and Plaza; Centro and Plaza run Renta; Norte has paid only its first week. */
async function threeBranches(page: Page): Promise<void> {
  const norte = '00000000-0000-4000-8000-0000000000a1';
  const plaza = '00000000-0000-4000-8000-0000000000a2';
  let centro = '';
  await page.route('**/v1/locations*', async (route) => {
    const body = await json(route);
    const first = body?.items[0];
    if (body === null || first === undefined) return;
    centro = String(first.id);
    const more = (id: string, name: string) => ({ ...first, id, name });
    await route.fulfill({
      json: { ...body, items: [first, more(norte, 'Norte'), more(plaza, 'Plaza')] },
    });
  });
  const week = (n: number, loc: string, start: string, end: string) => ({
    id: `00000000-0000-4000-8000-00000000b00${String(n)}`,
    location_id: loc,
    period_start: start,
    period_end: end,
    amount: 2500000,
    version: 1,
  });
  await remember(page, {
    payroll: () => [
      week(1, centro, '2026-11-30', '2026-12-06'),
      week(2, centro, '2026-12-07', '2026-12-13'),
      week(3, centro, '2026-12-14', '2026-12-20'),
      week(4, norte, '2026-11-30', '2026-12-06'),
      week(5, plaza, '2026-11-30', '2026-12-06'),
      week(6, plaza, '2026-12-07', '2026-12-13'),
      week(7, plaza, '2026-12-14', '2026-12-20'),
    ],
    costs: (items) => {
      const rent = items.find((c) => c.name === 'Renta del local');
      return [
        ...items,
        { ...rent, id: '00000000-0000-4000-8000-00000000c001', location_id: plaza },
      ];
    },
  });
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`el mes at ${name}`, () => {
    test.use({ viewport: size });

    test('says what is missing and a payroll Falta opens the prefilled form; saving clears it', async ({
      page,
    }) => {
      await remember(page);
      await openMonth(page);
      // the Resumen's payroll phrases for the same month: the mock's statement has one (30 nov - 6 dic)
      const review = page.getByRole('region', { name: 'Para revisar' });
      await expect(review).toContainText('1 pendiente');
      // the eye gets "1" once and a screen reader "1 pendiente" once, never "11 pendiente" (#2075)
      const spoken = await review.getByText('1 pendiente', { exact: true }).boundingBox();
      expect(spoken?.width).toBeLessThanOrEqual(1);
      expect(spoken?.height).toBeLessThanOrEqual(1);
      expect((await review.ariaSnapshot()).match(/1 pendiente/g)).toHaveLength(1);
      expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
      await expect(page.getByTestId('month-total')).toHaveText(/^\$[\d,]+\.\d\d$/);
      const group = page
        .getByRole('region', { name: 'Nómina' })
        .getByRole('group', { name: 'Centro' });
      const falta = group.getByRole('listitem').filter({ hasText: '30 nov – 6 dic 2026' });
      await expect(falta).toContainText('Falta');
      if (SHOTS !== undefined) await tall(page, `${SHOTS}/mes-${name}.png`);
      await falta.getByRole('button', { name: /Capturar la nómina de Centro/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nueva nómina' });
      await settled(sheet);
      await expect(sheet.getByLabel('Del')).toHaveValue('2026-11-30');
      await expect(sheet.getByLabel('Al')).toHaveValue('2026-12-06');
      for (const d of ['3', '1', '0', '0', '0', '0', '0'])
        await sheet.getByRole('button', { name: d, exact: true }).click();
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/mes-sheet-${name}.png` });
      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/payroll') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      expect((await posted).postDataJSON()).toMatchObject({
        amount: 3100000,
        period_start: '2026-11-30',
        period_end: '2026-12-06',
      });
      await expect(sheet).toBeHidden();
      await expect(falta).toContainText('$31,000.00');
      await expect(falta).not.toContainText('Falta');
    });

    test('Norte lacks two payroll weeks; a branch with no fixed costs offers to add one', async ({
      page,
    }) => {
      await page.clock.setFixedTime(new Date('2026-12-19T12:00:00-06:00'));
      await threeBranches(page);
      await openMonth(page);
      const payroll0 = page.getByRole('region', { name: 'Nómina' });
      const norte = payroll0.getByRole('group', { name: 'Norte' });
      await expect(norte.getByText('Falta', { exact: true })).toHaveCount(2);
      await expect(
        page
          .getByRole('region', { name: 'Nómina' })
          .getByRole('group', { name: 'Centro' })
          .getByText('Falta'),
      ).toHaveCount(0);
      await expect(
        page
          .getByRole('region', { name: 'Nómina' })
          .getByRole('group', { name: 'Plaza' })
          .getByText('Falta'),
      ).toHaveCount(0);
      const fixed = page.getByRole('region', { name: 'Costos fijos' });
      // fixed costs are automatic: no Falta, only the list per branch
      await expect(fixed.getByText('Falta', { exact: true })).toHaveCount(0);
      expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
      if (SHOTS !== undefined) await tall(page, `${SHOTS}/mes-tres-${name}.png`);
      await expect(fixed.getByRole('group', { name: 'Norte' })).toContainText('Sin costos fijos');
      await fixed.getByRole('button', { name: 'Agregar un costo fijo de Norte' }).click();
      const sheet = page.getByRole('dialog', { name: 'Nuevo costo fijo' });
      await settled(sheet);
      await expect(sheet.getByLabel('Sucursal')).toHaveText(/Norte/);
      await expect(sheet.getByLabel('Desde')).toHaveValue('2026-12-01');
      await sheet.getByLabel('Nombre').fill('Renta');
      for (const d of ['3', '0', '0', '0', '0', '0', '0'])
        await sheet.getByRole('button', { name: d, exact: true }).click();
      await sheet.getByLabel('Categoría').selectOption({ index: 1 });
      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/recurring-expenses') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      expect((await posted).postDataJSON()).toMatchObject({
        name: 'Renta',
        amount: 3000000,
        starts_on: '2026-12-01',
        location_id: '00000000-0000-4000-8000-0000000000a1',
      });
      await expect(sheet).toBeHidden();
      await expect(fixed.getByRole('group', { name: 'Norte' })).toContainText('Renta');

      await norte.getByRole('button', { name: /Capturar la nómina de Norte, 7 dic/ }).click();
      const payroll = page.getByRole('dialog', { name: 'Nueva nómina' });
      await settled(payroll);
      await expect(payroll.getByLabel('Del', { exact: true })).toHaveValue('2026-12-07');
      await expect(payroll.getByLabel('Al', { exact: true })).toHaveValue('2026-12-13');
      for (const d of ['1', '2', '0', '0', '0', '0', '0'])
        await payroll.getByRole('button', { name: d, exact: true }).click();
      await expect(payroll.getByLabel('Sucursal')).toHaveText(/Norte/);
      await payroll.getByRole('button', { name: 'Guardar' }).click();
      await expect(payroll).toBeHidden();
      await expect(norte.getByText('Falta', { exact: true })).toHaveCount(1);
    });

    test('is axe clean', async ({ page }) => {
      await openMonth(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  });
}

test('the five tabs are one line each at 390', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMonth(page);
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(5);
  const heights = await tabs.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  expect(heights[0]).toBeGreaterThanOrEqual(48);
  expect(heights[0]).toBeLessThanOrEqual(56);
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
});

test('the month steps back and cannot go past this one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMonth(page);
  await expect(page.getByRole('button', { name: 'Mes siguiente' })).toBeDisabled();
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(page.getByRole('heading', { name: 'Noviembre 2026' })).toBeVisible();
  await page.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(page.getByRole('heading', { name: 'Diciembre 2026' })).toBeVisible();
});
