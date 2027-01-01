import { AxeBuilder } from '@axe-core/playwright';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  cost,
  id,
  NORTE,
  openTab,
  outside,
  pay,
  serveLedger,
  TODAY,
  typeAmount,
} from './ledger-api';
import { animationsEnded } from './shell-helpers';

/**
 * Finanzas › Costos fijos and Nómina (#1117, #2061), with the lists answered as the real API does
 * (`ledger-api.ts`). Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

const total = (page: Page) => page.locator('.category-bar strong');
const listTotal = (page: Page) => page.locator('.ledger-total');
const costs = (page: Page) => page.getByRole('list', { name: 'Costos fijos vigentes' });
const weeks = (page: Page) => page.getByRole('list', { name: 'Nómina por semana' });
const month = (page: Page) => page.getByLabel('Mes', { exact: true });
const background = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const shot = async (page: Page, name: string) => {
  if (SHOTS === undefined) return;
  await animationsEnded(page);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(TODAY);
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`costos fijos y nómina at ${name}`, () => {
    test.use({ viewport: size });

    test('Costos fijos: the total a month by type, and each cost with its day', async ({
      page,
    }) => {
      await serveLedger(page);
      await openTab(page, 'Costos fijos');
      await expect(total(page)).toHaveText('$35,650.00');
      await expect(page.getByRole('list', { name: 'Por categoría' })).toContainText(
        'Renta$29,000.0081%',
      );
      const rent = costs(page).getByRole('listitem').first();
      await expect(rent).toContainText('Renta del local');
      await expect(rent).toContainText('1 ene 2026');
      await expect(rent).toContainText('$935.48 por día');
      await expect(rent).toContainText('$29,000.00');
      expect(await background(rent.locator('.category-chip'))).toBe(
        await background(page.locator('.category-bar li i').first()),
      );
      // the one that ended is not there and does not add up
      await expect(costs(page).getByRole('listitem')).toHaveCount(2);
      await expect(listTotal(page)).toContainText('$1,149.99');
      await expect(listTotal(page)).toContainText('$35,650.00');
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `fijos-${name}`);
    });

    test('a new fixed cost is captured in the panel, in integer centavos', async ({ page }) => {
      const api = await serveLedger(page);
      await openTab(page, 'Costos fijos');
      await page.getByRole('button', { name: /Nuevo costo fijo/ }).click();
      const panel = page.getByRole('dialog', { name: 'Nuevo costo fijo' });
      await animationsEnded(page);
      const hint = 'Con factura, escribe el monto sin IVA. Sin factura, el total que pagaste.';
      await expect(panel.getByTestId('ledger-amount')).toHaveAccessibleDescription(hint);
      await expect(panel.getByRole('button', { name: 'Guardar' })).toBeInViewport({ ratio: 1 });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await typeAmount(page, '125050');
      await panel.getByLabel('Nombre').fill('Internet');
      await panel.getByLabel('Categoría').selectOption('Luz, agua y gas');
      await shot(page, `fijos-panel-${name}`);
      await panel.getByRole('button', { name: 'Guardar' }).click();
      await expect(panel).toBeHidden();
      expect(api.writes[0]?.body).toEqual({
        name: 'Internet',
        amount: 125_050,
        category_id: id(2),
        location_id: id(90),
        starts_on: '2026-12-20',
      });
      await expect(costs(page)).toContainText('Internet');
      await expect(total(page)).toHaveText('$36,900.50');
    });

    test('C3: a week that crosses two months is only in the one it ends in', async ({ page }) => {
      await serveLedger(page);
      await openTab(page, 'Nómina');
      await expect(page.locator('.category-bar h3')).toHaveText('Nómina de diciembre');
      await expect(total(page)).toHaveText('$52,200.00');
      const across = weeks(page).getByRole('listitem').filter({ hasText: '30 nov – 6 dic 2026' });
      await expect(across).toContainText('47%');
      await expect(across).toContainText('$24,500.00');
      await expect(listTotal(page)).toContainText('$52,200.00');
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await shot(page, `nomina-${name}`);

      await month(page).selectOption('Noviembre 2026');
      await expect(total(page)).toHaveText('$25,900.00');
      await expect(across).toHaveCount(0);
      await expect(weeks(page)).toContainText('23 nov – 29 nov 2026');
    });

    test('C4: the week with nothing recorded is first and opens with its dates', async ({
      page,
    }) => {
      const api = await serveLedger(page);
      await openTab(page, 'Nómina');
      const first = weeks(page).getByRole('listitem').first();
      await expect(first).toContainText('14 dic – 20 dic 2026');
      await expect(first).toContainText('Sin capturar');
      await first.getByRole('button', { name: /^Capturar/ }).click();
      const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
      await expect(panel.getByLabel('Del', { exact: true })).toHaveValue('2026-12-14');
      await expect(panel.getByLabel('Al', { exact: true })).toHaveValue('2026-12-20');
      await typeAmount(page, '2810000');
      await shot(page, `nomina-panel-${name}`);
      await panel.getByRole('button', { name: 'Guardar' }).click();
      await expect(panel).toBeHidden();
      expect(api.writes[0]?.body).toMatchObject({
        amount: 2_810_000,
        period_start: '2026-12-14',
        period_end: '2026-12-20',
      });
      await expect(first).toContainText('$28,100.00');
      await expect(page.getByText('Sin capturar')).toHaveCount(0);
      await expect(total(page)).toHaveText('$80,300.00');
    });
  });
}

for (const width of [320, 360])
  for (const tab of ['Costos fijos', 'Nómina', 'El mes'] as const)
    test(`${tab}: nothing leaves the card on a ${String(width)} px phone`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await serveLedger(page, {
        branches: 2,
        costs: [
          cost(1, 'Renta del local y de la bodega de atrás', 1, 99_999_999),
          cost(2, 'Luz', 2, 665_000, { starts_on: '2027-01-01' }),
        ],
        payroll: [pay(1, '2026-12-07', '2026-12-13', 99_999_999, { area: 'admin' })],
      });
      await openTab(page, tab);
      await expect(page.locator('.expenses-table').first()).toBeVisible();
      await animationsEnded(page);
      expect(await outside(page)).toEqual([]);
    });

test('one that has not started, or is not monthly, is listed out of the total', async ({
  page,
}) => {
  await serveLedger(page, {
    costs: [
      cost(1, 'Renta del local', 1, 2_900_000),
      cost(2, 'Bodega', 1, 500_000, { starts_on: '2027-01-01' }),
      cost(3, 'Basura', 3, 20_000, { period: 'weekly' }),
    ],
  });
  await openTab(page, 'Costos fijos');
  await expect(total(page)).toHaveText('$29,000.00');
  const others = page.getByRole('list', { name: 'Fuera del total' }).getByRole('listitem');
  await expect(others.first()).toContainText('Empieza el 1 ene 2027');
  await expect(others.last()).toContainText('$200.00por semana');
});

test('a period saved here that counts in another month says where', async ({ page }) => {
  await serveLedger(page);
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /Nueva nómina/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
  await panel.getByLabel('Del', { exact: true }).fill('2026-12-28');
  await panel.getByLabel('Al', { exact: true }).fill('2027-01-03');
  await typeAmount(page, '100');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(
    page.getByText('Se guardó una nómina de $1.00. Cuenta en enero 2027.'),
  ).toBeVisible();
  await month(page).selectOption('Enero 2027');
  await expect(total(page)).toHaveText('$1.00');
});

test('a new amount takes the place of the old one', async ({ page }) => {
  const api = await serveLedger(page);
  await openTab(page, 'Costos fijos');
  await page.getByRole('button', { name: /^Luz/ }).click();
  const panel = page.getByRole('dialog', { name: 'Editar costo fijo' });
  await expect(panel.getByRole('button', { name: 'Guardar' })).toBeDisabled(); // nothing changed
  await panel.getByRole('button', { name: 'Borrar' }).click();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel).toBeHidden();
  expect(api.writes[0]?.body).toEqual({ version: 1, amount: 66_500 });
  await expect(costs(page).getByRole('listitem')).toHaveCount(2);
  await expect(total(page)).toHaveText('$29,665.00');
});

test('what is typed is not lost without asking', async ({ page }) => {
  await serveLedger(page);
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /Nueva nómina/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
  await typeAmount(page, '5');
  await page.keyboard.press('Escape');
  await expect(panel).toContainText('¿Salir sin guardar?');
  await panel.getByRole('button', { name: 'Seguir aquí' }).click();
  await expect(panel.getByTestId('ledger-amount')).toHaveText('$0.05');
});

test('a change by somebody else is said, and Recargar shows it without writing over it', async ({
  page,
}) => {
  const api = await serveLedger(page);
  await openTab(page, 'Costos fijos');
  await page.getByRole('button', { name: /^Luz/ }).click();
  const panel = page.getByRole('dialog', { name: 'Editar costo fijo' });
  api.costs[1] = cost(2, 'Luz', 2, 700_000, { version: 2 });
  await panel.getByLabel('Nombre').fill('Luz y agua');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText(
    'Alguien más cambió este registro. Recarga para ver lo último.',
  );
  await expect(panel.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Recargar' }).click();
  await expect(panel).toBeHidden();
  await expect(costs(page)).toContainText('$7,000.00');
  expect(api.costs[1]).toMatchObject({ name: 'Luz', amount: 700_000 });
});

const UNKNOWN = 'El servidor no contestó y no sabemos si se guardó. Reintenta.';

for (const lose of ['network', 'proxy'] as const) {
  test(`a new one with no answer (${lose}) locks, and is retried with the same key`, async ({
    page,
  }) => {
    const api = await serveLedger(page, { lose });
    await openTab(page, 'Nómina');
    await page.getByRole('button', { name: /^Capturar/ }).click();
    const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
    await typeAmount(page, '2810000');
    await panel.getByRole('button', { name: 'Guardar' }).click();
    await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
    await expect(panel.getByLabel('Al', { exact: true })).toBeDisabled();
    await expect(panel.getByRole('button', { name: '1', exact: true })).toBeDisabled();
    // a keyboard does not change it either
    await page.keyboard.press('5');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(panel.getByText('$28,100.00')).toBeVisible();
    await expect(page.getByText('Nómina guardada')).toHaveCount(0);
    api.lose = 'no';
    await panel.getByRole('button', { name: 'Reintentar' }).click();
    await expect(panel).toBeHidden();
    expect(api.writes).toHaveLength(2);
    expect(api.writes[1]).toEqual(api.writes[0]);
    expect(api.payroll).toHaveLength(4);
    await expect(total(page)).toHaveText('$80,300.00');
  });

  test(`a change with no answer (${lose}) is found when it is retried`, async ({ page }) => {
    const api = await serveLedger(page, { lose });
    await openTab(page, 'Costos fijos');
    await page.getByRole('button', { name: /^Luz/ }).click();
    const panel = page.getByRole('dialog', { name: 'Editar costo fijo' });
    await panel.getByRole('button', { name: 'Borrar' }).click();
    await panel.getByRole('button', { name: 'Guardar' }).click();
    await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
    // the retry meets its own change, and the list that would say so does not load: not known yet
    api.lose = 'no';
    api.deaf = true;
    await panel.getByRole('button', { name: 'Reintentar' }).click();
    await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
    api.deaf = false;
    await panel.getByRole('button', { name: 'Reintentar' }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByText('Costo fijo guardado')).toBeVisible();
    expect(api.costs.filter((c) => c.name === 'Luz')).toHaveLength(2); // the old one and one new
    await expect(total(page)).toHaveText('$29,665.00');
  });
}

test('a retry that gets its first answer again shows what the server has now', async ({ page }) => {
  const api = await serveLedger(page, { lose: 'network' });
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /^Capturar/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
  await typeAmount(page, '2810000');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
  api.lose = 'no';
  const made = api.payroll[3];
  if (made !== undefined) api.payroll[3] = { ...made, amount: 3_000_000, version: 2 };
  await panel.getByRole('button', { name: 'Reintentar' }).click();
  await expect(panel).toBeHidden();
  await expect(total(page)).toHaveText('$82,200.00');
});

test('the oldest month knows the period before it', async ({ page }) => {
  await serveLedger(page, {
    payroll: [
      pay(1, '2025-12-16', '2025-12-31', 100),
      pay(2, '2026-01-01', '2026-01-15', 200),
      pay(3, '2026-01-16', '2026-01-31', 300),
    ],
  });
  await openTab(page, 'Nómina');
  await month(page).selectOption('Enero 2026');
  await expect(total(page)).toHaveText('$5.00');
  await expect(page.getByText('Sin capturar')).toHaveCount(0);
  await expect(month(page).getByRole('option').last()).toHaveText('Enero 2026');
});

test('closed with no answer, the list says what the server has, or that it is old', async ({
  page,
}) => {
  const api = await serveLedger(page, { lose: 'network' });
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /^7 dic/ }).click();
  const panel = page.getByRole('dialog', { name: 'Editar nómina' });
  await panel.getByRole('button', { name: 'Borrar' }).click();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
  api.deaf = true;
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await panel.getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'No pudimos leer lo último. Estas cifras pueden haber cambiado.',
  );
  await expect(total(page)).toHaveText('$52,200.00');
  api.deaf = false;
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(total(page)).toHaveText('$27,270.00');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('after a lost answer, what somebody else left is not blamed on them nor written over', async ({
  page,
}) => {
  const api = await serveLedger(page, { lose: 'network' });
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /^7 dic/ }).click();
  const panel = page.getByRole('dialog', { name: 'Editar nómina' });
  await panel.getByRole('button', { name: 'Borrar' }).click();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText(UNKNOWN);
  api.lose = 'no';
  api.payroll[2] = pay(3, '2026-12-07', '2026-12-13', 3_000_000, { version: 3 });
  await panel.getByRole('button', { name: 'Reintentar' }).click();
  await expect(panel.getByRole('alert')).toHaveText(
    'Este registro ya cambió. Recarga para ver lo último.',
  );
  await panel.getByRole('button', { name: 'Recargar' }).click();
  await expect(total(page)).toHaveText('$54,500.00');
});

test('a refusal keeps the panel, unlocked, and says why', async ({ page }) => {
  await serveLedger(page);
  await openTab(page, 'Nómina');
  await page.route(/\/v1\/finance\/payroll$/, (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'conflict', message: 'x', message_es: 'Ya hay una nómina.' } },
    }),
  );
  await page.getByRole('button', { name: /^Capturar/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nueva nómina' });
  await typeAmount(page, '5');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Ya hay una nómina.');
  await expect(panel.getByLabel('Al', { exact: true })).toBeEnabled();
});

test.describe('Eliminar', () => {
  const panelOf = (page: Page) => page.getByRole('dialog', { name: 'Editar nómina' });
  const remove = (page: Page) => panelOf(page).getByRole('button', { name: 'Eliminar' }).last();
  const ask = async (page: Page) => {
    await openTab(page, 'Nómina');
    await page.getByRole('button', { name: /^7 dic/ }).click();
    await remove(page).click();
    await expect(panelOf(page)).toContainText('¿Eliminar la nómina de Centro');
  };

  test('asks first: Escape closes only the question, and confirming removes it', async ({
    page,
  }) => {
    const api = await serveLedger(page);
    await ask(page);
    await expect(panelOf(page).getByRole('button', { name: 'Cancelar' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panelOf(page)).not.toContainText('¿Eliminar la nómina de');
    expect(api.writes).toEqual([]);
    await remove(page).click();
    await remove(page).click();
    await expect(panelOf(page)).toBeHidden();
    await expect(total(page)).toHaveText('$24,500.00');
    // its week has nothing recorded now
    await expect(page.getByText('Sin capturar')).toHaveCount(2);
  });

  test('with no answer it is not known; the retry finds it gone', async ({ page }) => {
    const api = await serveLedger(page, { lose: 'network' });
    await ask(page);
    await remove(page).click();
    await expect(panelOf(page).getByRole('alert')).toHaveText(
      'El servidor no contestó y no sabemos si se eliminó. Reintenta.',
    );
    await expect(panelOf(page).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    api.lose = 'no';
    await remove(page).click();
    await expect(panelOf(page)).toBeHidden();
    await expect(page.getByText('Nómina eliminada')).toBeVisible();
    await expect(total(page)).toHaveText('$24,500.00');
  });
});

test('offline disables Guardar and Eliminar', async ({ page }) => {
  await serveLedger(page);
  await openTab(page, 'Nómina');
  await page.getByRole('button', { name: /^7 dic/ }).click();
  const panel = page.getByRole('dialog', { name: 'Editar nómina' });
  await page.context().setOffline(true);
  await expect(panel.getByRole('button', { name: 'Sin conexión' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Eliminar' })).toBeDisabled();
  await page.context().setOffline(false);
});

test('empty and failed lists say so, with a retry', async ({ page }) => {
  const api = await serveLedger(page, { costs: [], payroll: [] });
  await openTab(page, 'Costos fijos');
  await expect(page.getByText('Aún no hay costos fijos')).toBeVisible();
  api.deaf = true;
  await page.getByRole('tab', { name: 'Nómina' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  api.deaf = false;
  api.payroll.push(pay(1, '2026-12-14', '2026-12-20', 100, { location_id: NORTE }));
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(total(page)).toHaveText('$1.00');
});
