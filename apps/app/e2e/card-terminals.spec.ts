import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * Card fees by terminal (#1400) against the mock API: Desglose's "Comisiones de tarjeta" and
 * Gastos y nómina › Terminales. The demo has no terminals, so the tests route their own over the
 * mock's answers. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function openFinance(page: Page): Promise<void> {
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
  await expect(page.getByTestId('profit')).toBeVisible();
}

async function openTerminals(page: Page): Promise<void> {
  await openFinance(page);
  await toTerminals(page);
}

async function toTerminals(page: Page): Promise<void> {
  const sections = navigation(page).getByRole('group', { name: 'Secciones de Finanzas' });
  if ((await sections.count()) > 0)
    await sections.getByRole('button', { name: 'Gastos y nómina' }).click();
  else await page.getByRole('button', { name: 'Gastos y nómina' }).click();
  await page.getByRole('tab', { name: 'Terminales' }).click();
  await animationsEnded(page); // the view slides in, and axe reads colours
}

const BANORTE = {
  id: '0c7e1400-0000-5000-8000-000000000001',
  name: 'Banorte',
  fee_pct: '3.4',
  starts_on: '2026-01-05',
  ends_on: null,
  version: 1,
};

/** The statement's card fees, split between Banorte and no terminal. */
async function twoParts(page: Page): Promise<void> {
  await page.route(/\/v1\/finance\/income-statement/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      total: { lines: { card_fees: number; card_fees_by_terminal: unknown[] } };
    };
    const { lines } = body.total;
    lines.card_fees_by_terminal = [
      {
        terminal_id: BANORTE.id,
        name: BANORTE.name,
        fee_pct: BANORTE.fee_pct,
        charged: 7_432_100,
        fee: lines.card_fees - 10_000,
      },
      { terminal_id: null, name: null, fee_pct: '3.5', charged: 246_300, fee: 10_000 },
    ];
    await route.fulfill({ response, json: body });
  });
}

/** Banorte on the first branch; a change of it answers with the change applied. */
async function oneTerminal(page: Page): Promise<void> {
  await page.route(/\/v1\/finance\/card-terminals/, async (route) => {
    const request = route.request();
    // A new terminal is answered here, never stored: the mock keeps what finance makes (#1452),
    // and one in use would make every card payment of the run ask which terminal.
    if (request.method() === 'POST') {
      const made = request.postDataJSON() as object;
      return route.fulfill({
        status: 201,
        json: { ...made, id: '0c7e1400-0000-5000-8000-000000000002', version: 1 },
      });
    }
    const auth = { authorization: request.headers().authorization ?? '' };
    const goals = await page.request.get('/v1/finance/sales-goals', { headers: auth });
    const { items } = (await goals.json()) as { items: { location_id: string }[] };
    const row = { ...BANORTE, location_id: items[0]?.location_id };
    await route.fulfill({
      json:
        request.method() === 'PATCH'
          ? { ...row, ...(request.postDataJSON() as object), version: 2 }
          : { items: [row], next_cursor: null },
    });
  });
}

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

const settled = (page: Page) =>
  // `finished` rejects with AbortError when an animation is cancelled (its element leaves the
  // page): a cancelled animation is over, not a failure (#1438; as `sheet-fit`, `r4-small`).
  page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`terminales at ${name}`, () => {
    test.use({ viewport: size });

    test('the demo, with no terminals, keeps the line closed and the list empty', async ({
      page,
    }) => {
      // The mock keeps the terminals other tests of the run made (#1452): this one shows none.
      await page.route(/\/v1\/finance\/card-terminals/, (route) =>
        route.fulfill({ json: { items: [], next_cursor: null } }),
      );
      await openFinance(page);
      await page.getByRole('tab', { name: 'Desglose' }).click();
      await expect(page.locator('[data-row="card_fees"]')).toBeVisible();
      await expect(page.locator('[data-row="card_fees"] button')).toHaveCount(0);
      await toTerminals(page);
      await expect(page.getByText('Aún no hay terminales')).toBeVisible();
    });

    test('Desglose opens the card fees by terminal', async ({ page }) => {
      await twoParts(page);
      await openFinance(page);
      await page.getByRole('tab', { name: 'Desglose' }).click();
      const line = page.locator('[data-row="card_fees"]');
      await expect(line.locator('th .finance-hint')).toHaveText('Banorte, Sin terminal');
      const fee = (await line.locator('td').first().innerText()).split('\n')[0] ?? '';
      await line.getByRole('button', { name: /Comisiones de tarjeta/ }).click();
      const detail = page.locator('.finance-table tr.is-detail');
      await expect(detail).toHaveCount(2);
      await expect(detail.locator('th')).toContainText(['Banorte', 'Sin terminal']);
      await expect(detail.first().locator('td').first()).not.toContainText(fee);
      const note = detail.first().locator('.finance-note > span');
      await expect(note).toHaveText(['Cobró $74,321', '3.4% + IVA']);
      // a phone says it on two lines, without the dot
      const [first, second] = [await note.nth(0).boundingBox(), await note.nth(1).boundingBox()];
      if (name === 'phone') {
        await expect(detail.first().locator('.finance-note > i')).toBeHidden();
        expect(second?.y ?? 0).toBeGreaterThan(first?.y ?? 0);
      } else expect(second?.y).toBe(first?.y);
      await noOverflow(page);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/1400-desglose-${name}.png`, fullPage: true });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    test('lists the terminals, adds one and stops using one', async ({ page }) => {
      await oneTerminal(page);
      await openTerminals(page);
      const list = page.getByRole('list', { name: 'Terminales de tarjeta' });
      await expect(list).toContainText('Banorte');
      await expect(list).toContainText('3.4% + IVA');
      await expect(list).toContainText('desde 5 ene 2026');
      await noOverflow(page);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/1400-lista-${name}.png` });

      await page.getByRole('button', { name: /Nueva terminal/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nueva terminal' });
      await settled(page);
      await sheet.getByLabel('Nombre').fill('Clip');
      await sheet.getByLabel('Porcentaje de comisión').fill('101');
      await expect(sheet.getByRole('button', { name: 'Guardar' })).toBeDisabled();
      await sheet.getByLabel('Porcentaje de comisión').fill('3,6');
      const place = sheet.getByLabel('Sucursal');
      if ((await place.count()) > 0) await place.selectOption({ index: 1 });
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/1400-nueva-${name}.png` });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/card-terminals') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      expect((await posted).postDataJSON()).toMatchObject({
        name: 'Clip',
        fee_pct: '3.6',
        starts_on: '2026-12-01',
      });
      await expect(sheet).toBeHidden();
      await expect(list).toContainText('Clip');

      await list.getByRole('button', { name: /Banorte/ }).click();
      const edit = page.getByRole('dialog', { name: 'Editar terminal' });
      await settled(page);
      await edit.getByLabel('Dejar de usar: último día').fill('2026-11-30');
      const patched = page.waitForRequest((r) => r.method() === 'PATCH');
      await edit.getByRole('button', { name: 'Guardar' }).click();
      expect((await patched).postDataJSON()).toEqual({ version: 1, ends_on: '2026-11-30' });
      await expect(list.getByRole('button', { name: /Banorte/ })).toContainText(
        'Terminó el 30 nov 2026',
      );
    });
  });
}
