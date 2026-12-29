import { AxeBuilder } from '@axe-core/playwright';
import { pickPeriod } from './finance-helpers';
import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Resumen › Dinero perdido (#210), against the mock API, which adds it up from its own
 * counts, waste and purchases. On 1 December: $420.00 missing, $62.50 wasted and $370.00 of a rise.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const LOSSES = '**/v1/reports/losses?*';
const card = (page: Page) => page.getByRole('region', { name: 'Dinero perdido' });
const part = (page: Page, name: string) => card(page).getByRole('button', { name });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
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
  await expect(card(page)).toBeVisible();
}

async function pickDates(page: Page, from: string, to: string): Promise<void> {
  await page.getByRole('button', { name: /^Ver (?!comparación)/ }).click();
  const panel = page.getByRole('dialog', { name: 'Periodo' });
  await panel.getByRole('button', { name: 'Elegir fechas' }).click();
  await panel.getByLabel('Desde').fill(from);
  await panel.getByLabel('Hasta').fill(to);
  await panel.getByRole('button', { name: 'Ver comparación' }).click();
  await expect(panel).toHaveCount(0);
}

/** The mock's answer with something else in it. */
const answer = (page: Page, over: object) =>
  page.route(LOSSES, async (route) => {
    const real = await route.fetch();
    await route.fulfill({ response: real, json: { ...((await real.json()) as object), ...over } });
  });

for (const [device, width, height] of [
  ['laptop', 1280, 850],
  ['phone', 390, 844],
  ['small phone', 360, 740],
] as const) {
  test.describe(`Dinero perdido (#210), ${device}`, () => {
    test.use({ viewport: { width, height } });

    test('one total and the three parts it is the sum of; each opens its lines', async ({
      page,
    }) => {
      await openFinance(page);
      await expect(page.getByTestId('lost')).toHaveText('$852.50');
      await expect(card(page)).toContainText('Diciembre, hasta hoy');
      await expect(card(page).getByRole('list').getByRole('button')).toHaveText([
        'Faltó al contar$420.00',
        'Merma$62.50',
        'Subidas de precio$370.00',
      ]);
      const fits = () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
      expect(await fits()).toBeLessThanOrEqual(0);
      const seen = await new AxeBuilder({ page }).include('.finance').analyze();
      expect(seen.violations).toEqual([]);
      if (SHOTS !== undefined) {
        await card(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/tarjeta-${width}.png`, fullPage: true });
      }

      const panel = page.getByRole('dialog');
      for (const [name, says] of [
        ['Faltó al contar', /Bistec de res2 kg en 1 conteo\$420\.00/],
        ['Merma', /Aguacate Hass500 g en 1 merma\$44\.50.*Corona 355 ml1 pza en 1 merma\$18\.00/],
        ['Subidas de precio', /Suadero\$37\.00 más por kg, en 10 kg\$370\.00/],
      ] as const) {
        await part(page, name).focus();
        await page.keyboard.press('Enter');
        await expect(panel.getByRole('heading', { name })).toBeVisible();
        await expect(panel.getByRole('list')).toHaveText(says);
        await expect(panel.getByRole('button', { name: 'Ver conteos' })).toHaveCount(
          name === 'Faltó al contar' ? 1 : 0,
        );
        if (SHOTS !== undefined) {
          await page.waitForTimeout(350); // the rise of the window
          await page.screenshot({ path: `${SHOTS}/${name.slice(0, 5)}-${width}.png` });
        }
        if (name === 'Merma') {
          // the window fades in (#1372): its contrast is measured once it is still
          await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
          const open = await new AxeBuilder({ page }).include('.pos-sheet').analyze();
          expect(open.violations).toEqual([]);
        }
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
        await expect(part(page, name)).toBeFocused();
      }
    });
  });
}

test('the days are the month of the last day chosen', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/reports/losses')) asked.push(new URL(r.url()).search);
  });
  await openFinance(page);
  await expect(page.getByTestId('lost')).toHaveText('$852.50');
  await pickPeriod(page, 'Mes'); // it ends today too: the same days, not read again
  await expect(page.getByTestId('lost')).toHaveText('$852.50');
  expect(new Set(asked)).toEqual(new Set(['?start=2026-12-01&end=2026-12-01']));

  await pickDates(page, '2026-11-10', '2026-11-30');
  await expect(card(page)).toContainText('Noviembre');
  await expect(card(page)).not.toContainText('hasta');
  await expect(page.getByTestId('lost')).toHaveText('$238.00');
  expect(asked.at(-1)).toBe('?start=2026-11-01&end=2026-11-30');
  await part(page, 'Merma').click();
  await expect(page.getByRole('dialog')).toContainText('Nada en este mes');
  await page.keyboard.press('Escape');

  // nobody counted yet by the 20th, and a count made today would not be of those days
  await pickDates(page, '2026-11-10', '2026-11-20');
  await expect(card(page)).toContainText('Noviembre, hasta el 20');
  await expect(card(page)).toContainText('No se contó el inventario en estas fechas');
  await expect(card(page).getByRole('button')).toHaveCount(0);

  await page.getByLabel('Sucursal').selectOption({ index: 1 });
  await expect.poll(() => asked.at(-1)).toMatch(/end=2026-11-20&location_id=/);
});

test('without a count it asks for one, and Contar starts it', async ({ page }) => {
  await answer(page, {
    total: null,
    shortage: null,
    counted_location_ids: [],
    uncounted_location_ids: ['705e8e51-376b-5785-adbb-405eff4e2a22'],
  });
  await openFinance(page);
  await expect(card(page)).toContainText('Cuenta tu inventario para ver este número');
  await expect(card(page)).toContainText('Sin un conteo no se sabe cuánto falta.');
  await expect(card(page)).not.toContainText('$');
  if (SHOTS !== undefined) await card(page).screenshot({ path: `${SHOTS}/sin-conteo.png` });
  await card(page).getByRole('button', { name: 'Contar' }).click();
  await expect(page.getByLabel('¿Cuánto hay de Bistec de res? En kg')).toBeVisible();
});

test('a branch nobody counted is said, and Ver conteos opens Conteos', async ({ page }) => {
  await answer(page, { uncounted_location_ids: ['00000000-0000-4000-8000-000000000009'] });
  await openFinance(page);
  await expect(page.getByTestId('lost')).toHaveText('$852.50');
  await expect(card(page)).toContainText('Incompleto: falta contar en 1 sucursal.');
  if (SHOTS !== undefined) await card(page).screenshot({ path: `${SHOTS}/incompleto.png` });
  await part(page, 'Faltó al contar').click();
  await page.getByRole('button', { name: 'Ver conteos' }).click();
  await expect(page.getByText('Faltó $420.00')).toBeVisible();
});

test('Ver conteos shows the counts, and a half typed one is still there', async ({ page }) => {
  await openFinance(page);
  const seeCounts = async () => {
    await part(page, 'Faltó al contar').click();
    await page.getByRole('button', { name: 'Ver conteos' }).click();
    await expect(page.getByText('Faltó $420.00')).toBeVisible();
  };
  const typed = page.getByLabel('¿Cuánto hay de Bistec de res? En kg');
  await seeCounts();
  await page.getByRole('button', { name: 'Contar', exact: true }).click();
  await typed.fill('3');
  await navigation(page).getByRole('button', { name: 'Finanzas', exact: true }).click();
  await seeCounts();
  await expect(typed).toHaveCount(0);
  await page.getByRole('button', { name: 'Contar', exact: true }).click();
  await expect(typed).toHaveValue('3');
});

test('a long name without spaces stays clear of its amount', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const line = { ingredient_id: 'x', base_unit: 'g', qty: '500', times: 1, value: 123456789 };
  await answer(page, { waste: { value: line.value, lines: [{ ...line, name: 'Ñ'.repeat(120) }] } });
  await openFinance(page);
  await part(page, 'Merma').click();
  const row = page.getByRole('dialog').getByRole('listitem');
  const fits = await row.evaluate((li) => li.firstElementChild?.scrollWidth ?? 0);
  const box = await row.locator('span').first().boundingBox();
  const amount = await row.locator('.mono').boundingBox();
  if (box === null || amount === null) throw new Error('missing boxes');
  expect(box.x + Math.max(box.width, fits)).toBeLessThanOrEqual(amount.x);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/nombre-largo-360.png` });
});

test('while it loads, or when it fails, the rest of Resumen is there', async ({ page }) => {
  let go = (): void => undefined;
  const held = new Promise<void>((done) => {
    go = done;
  });
  let broken = true;
  await page.route(LOSSES, async (route) => {
    await held;
    await (broken ? route.fulfill({ status: 500 }) : route.continue());
  });
  await openFinance(page);
  await expect(
    card(page).getByRole('status', { name: 'Cargando el dinero perdido…' }),
  ).toBeVisible();
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  go();
  await expect(card(page).getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  if (SHOTS !== undefined) await card(page).screenshot({ path: `${SHOTS}/error.png` });
  broken = false;
  await card(page).getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByTestId('lost')).toHaveText('$852.50');
});
