import { AxeBuilder } from '@axe-core/playwright';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * TM-2060: Gastos with its total by category, chips and filters. The API is the mock's, with a
 * month of expenses answered here a page at a time, as the real one does.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

/** The one place that knows how to reach the screen. */
async function openExpenses(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goToExpenses(page);
}
async function goToExpenses(page: Page): Promise<void> {
  await expect(navigation(page)).toBeVisible();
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
  await expect(page.locator('.category-bar')).toBeVisible();
}

const id = (n: number) => `0190c000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const CATEGORIES = [
  { id: id(1), name: 'Mantenimiento', kind: 'variable', color: 'celeste', version: 1 },
  { id: id(2), name: 'Limpieza', kind: 'variable', color: 'lima', version: 1 },
  { id: id(3), name: 'Insumos varios', kind: 'variable', color: 'rosa', version: 1 },
  // archived, and it still has an expense of this month
  { id: id(4), name: 'Fumigación', kind: 'variable', color: 'arena', version: 1, is_active: false },
];

interface Row {
  id: string;
  location_id: string;
  category_id: string;
  amount: number;
  business_date: string;
  payment_method: string;
  description: string | null;
  cash_movement_id: string | null;
  created_by: string;
  created_at: string;
  version: number;
}
const row = (
  n: number,
  day: string,
  category: number,
  amount: number,
  payment_method: string,
  description: string | null,
): Row => ({
  id: id(100 + n),
  location_id: id(90),
  category_id: id(category),
  amount,
  business_date: day,
  payment_method,
  description,
  cash_movement_id: null,
  created_by: id(91),
  created_at: `${day}T18:00:00Z`,
  version: 1,
});
const MONTH: Row[] = [
  row(1, '2026-12-01', 3, 35_000, 'cash', 'Hielo'),
  row(2, '2026-12-04', 1, 500_000, 'cash', 'Pintura'),
  row(3, '2026-12-10', 3, 35_000, 'cash', 'Servilletas'),
  row(4, '2026-12-12', 1, 1_500_001, 'card', 'Reparación del refrigerador'),
  row(5, '2026-12-16', 2, 62_000, 'cash', 'Jabón, cloro y bolsas'),
  row(6, '2026-12-18', 4, 5_000, 'voucher', null),
];
const OLD: Row[] = [row(7, '2026-11-20', 2, 9_900, 'cash', 'Escobas')];

/** The list of the API: filtered by dates, `size` at a time, and it keeps what is changed. */
async function serve(page: Page, rows: Row[], size = 200): Promise<{ asked: () => number }> {
  let asked = 0;
  const kept = [...rows];
  await page.route('**/v1/finance/expense-categories*', (route) =>
    route.fulfill({
      json: {
        items: CATEGORIES.filter(
          (c) => c.is_active !== false || route.request().url().includes('include_inactive=true'),
        ),
        next_cursor: null,
      },
    }),
  );
  await page.route(/\/v1\/finance\/expenses(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Partial<Row>;
      const made = { ...row(50 + kept.length, '2026-12-21', 1, 1, 'cash', null), ...body };
      kept.push(made);
      return route.fulfill({ status: 201, json: made });
    }
    asked += 1;
    const query = new URL(request.url()).searchParams;
    const [start, end] = [query.get('start') ?? '', query.get('end') ?? '9'];
    const at = Number(query.get('cursor') ?? 0);
    const found = kept.filter((e) => e.business_date >= start && e.business_date <= end);
    return route.fulfill({
      json: {
        items: found.slice(at, at + size),
        next_cursor: at + size < found.length ? String(at + size) : null,
      },
    });
  });
  await page.route('**/v1/finance/expenses/*', (route) => {
    const at = kept.findIndex((e) => route.request().url().endsWith(e.id));
    const was = kept[at];
    if (was === undefined) return route.fallback();
    const next = { ...was, ...(route.request().postDataJSON() as Partial<Row>), version: 2 };
    kept[at] = next;
    return route.fulfill({ json: next });
  });
  return { asked: () => asked };
}

const sheet = (page: Page) => page.locator('.expenses-sheet');
const total = (page: Page) => page.locator('.category-bar strong');
const listTotal = (page: Page) => page.locator('.moving-rows > .expenses-total');
const rows = (page: Page) => page.locator('.expenses-table').getByRole('listitem');
const legend = (page: Page) => page.getByRole('list', { name: 'Gastos por categoría' });
const clear = (page: Page) => page.getByRole('button', { name: 'Quitar filtros' });
const type = (page: Page) => page.getByLabel('Tipo de gasto');
const method = (page: Page) => page.getByRole('combobox', { name: 'Forma de pago' });
const background = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-21T12:00:00-06:00'));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`gastos at ${name}`, () => {
    test.use({ viewport: size });

    test('C1, C2: the bar is the exact total and each chip has the colour of its part', async ({
      page,
    }) => {
      await serve(page, MONTH);
      await openExpenses(page);
      await animationsEnded(page);
      await expect(page.getByRole('heading', { name: 'Gastos de este mes' })).toBeVisible();
      await expect(total(page)).toHaveText('$21,370.01');
      // 93.59, 2.90, 3.28 and 0.23: whole percents that leave room for the "<1%"
      await expect(legend(page).getByRole('listitem')).toHaveText([
        'Mantenimiento$20,000.0193%',
        'Limpieza$620.003%',
        'Insumos varios$700.003%',
        'Fumigación$50.00<1%',
      ]);
      const parts = page.locator('.grow-bar-part');
      const widths = () =>
        parts.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().width));
      const track = (await page.locator('.grow-bar-track').boundingBox())?.width ?? 0;
      // it grows once it is seen, a moment after the list
      await expect
        .poll(async () => (await widths()).reduce((a, b) => a + b))
        .toBeGreaterThan(track - 0.5);
      await animationsEnded(page);
      expect((await widths()).reduce((a, b) => a + b)).toBeLessThan(track + 0.5);
      expect(Math.min(...(await widths()))).toBeGreaterThanOrEqual(5.9);
      for (const [at, { name: category }] of CATEGORIES.entries()) {
        const color = await background(parts.nth(at));
        const chips = page.locator('.category-chip', { hasText: category });
        expect(await background(chips.first())).toBe(color);
        expect(await background(legend(page).getByRole('listitem').nth(at).locator('i'))).toBe(
          color,
        );
      }
      // newest first; without a note, only the chip
      await expect(rows(page)).toHaveCount(6);
      await expect(rows(page).first()).toHaveText('18 dicFumigaciónVales$50.00');
      await expect(rows(page).nth(1)).toHaveText(
        '16 dicJabón, cloro y bolsasLimpiezaEfectivo$620.00',
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/gastos-${name}.png` });
    });

    test('C3: a type changes the list and its total; the bar stays whole, the rest faded', async ({
      page,
    }) => {
      await serve(page, MONTH);
      await openExpenses(page);
      await animationsEnded(page);
      await type(page).selectOption({ label: 'Limpieza' });
      await expect(rows(page)).toHaveCount(1);
      await expect(listTotal(page)).toHaveText('Total de Limpieza$620.00');
      await expect(total(page)).toHaveText('$21,370.01');
      await expect(legend(page).getByRole('listitem')).toHaveCount(4);
      await animationsEnded(page);
      expect(
        await page
          .locator('.grow-bar-part')
          .evaluateAll((all) => all.map((e) => getComputedStyle(e).opacity)),
      ).toEqual(['0.25', '1', '0.25', '0.25']);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/gastos-limpieza-${name}.png` });

      // the payment method changes the total and the bar too
      await clear(page).click();
      await expect(type(page)).toBeFocused();
      await expect(clear(page)).toHaveCount(0);
      await method(page).selectOption({ label: 'Tarjeta' });
      await expect(total(page)).toHaveText('$15,000.01');
      await expect(legend(page).getByRole('listitem')).toHaveText(['Mantenimiento$15,000.01100%']);
      await expect(
        page.getByRole('heading', { name: 'Gastos de este mes, tarjeta' }),
      ).toBeVisible();
    });

    test('C4: nothing with those filters says so and offers to remove them', async ({ page }) => {
      await serve(page, MONTH);
      await openExpenses(page);
      await method(page).selectOption({ label: 'Tarjeta' });
      await type(page).selectOption({ label: 'Limpieza' });
      await expect(page.getByText('No hay gastos con estos filtros')).toBeVisible();
      await expect(clear(page)).toBeInViewport({ ratio: 1 });
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/gastos-nada-${name}.png` });
      await clear(page).click();
      await expect(rows(page)).toHaveCount(6);
      expect(new URL(page.url()).search).toBe('');
    });

    test('C6: an expense the filters hide is saved, and the screen says it is hidden', async ({
      page,
    }) => {
      await serve(page, MONTH);
      await openExpenses(page);
      await type(page).selectOption({ label: 'Limpieza' });
      await page.getByRole('button', { name: /Nuevo gasto/ }).click();
      const panel = page.getByRole('dialog', { name: 'Nuevo gasto' });
      for (const d of ['8', '0', '0', '0'])
        await panel.getByRole('button', { name: d, exact: true }).click();
      await panel.getByRole('button', { name: 'Mantenimiento' }).click();
      await panel.getByRole('button', { name: 'Efectivo' }).click();
      await panel.getByRole('button', { name: 'Guardar' }).click();
      await expect(panel).toBeHidden();
      const note = page.getByText('Se guardó un gasto de $80.00. Los filtros lo ocultan.');
      await expect(note).toBeVisible();
      await expect(rows(page)).toHaveCount(1);
      await expect(total(page)).toHaveText('$21,450.01');
      await expect(page.locator('.slide-panel-out')).toHaveCount(0);
      await animationsEnded(page);
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/gastos-oculto-${name}.png` });
      await clear(page).click();
      await expect(note).toHaveCount(0);
      await expect(rows(page)).toHaveCount(7);
    });

    test('C7: one from the drawer changes only its type and its note', async ({ page }) => {
      const fromDrawer = MONTH.map((e) =>
        e.description === 'Hielo' ? { ...e, cash_movement_id: id(300) } : e,
      );
      await serve(page, fromDrawer);
      await openExpenses(page);
      await page.getByRole('button', { name: /^Hielo/ }).click();
      const panel = page.getByRole('dialog', { name: 'Cambiar gasto' });
      await expect(panel.locator('.expense-facts')).toHaveText(
        'Monto$350.00Fecha1 dic 2026Forma de pagoEfectivoSalió deLa caja',
      );
      await expect(panel.locator('input, select')).toHaveCount(1);
      await expect(panel.getByRole('group')).toHaveCount(1);
      const save = panel.getByRole('button', { name: 'Guardar' });
      await expect(save).toBeDisabled();
      await panel.getByRole('button', { name: 'Limpieza' }).click();
      await panel.getByLabel('Nota').fill('Hielo y agua');
      await animationsEnded(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/gastos-caja-${name}.png` });
      const sent = page.waitForRequest((r) => r.method() === 'PATCH');
      await save.click();
      expect((await sent).postDataJSON()).toEqual({
        version: 1,
        category_id: id(2),
        description: 'Hielo y agua',
      });
      await expect(panel).toBeHidden();
      await expect(page.getByRole('button', { name: /^Hielo y agua/ })).toBeFocused();
      await expect(rows(page).last()).toContainText('Limpieza');
    });
  });
}

for (const width of [320, 360])
  test(`nothing leaves the card on a ${String(width)} px phone`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await serve(page, MONTH);
    await openExpenses(page);
    await animationsEnded(page);
    const wide = await page.locator('.expenses').evaluate((card) => {
      const edge = card.getBoundingClientRect().right;
      return [...card.querySelectorAll('*')]
        .filter((e) => e.getBoundingClientRect().right > edge + 0.5)
        .map((e) => e.getAttribute('class') ?? e.tagName);
    });
    expect(wide).toEqual([]);
  });

test('C5: the total has every page of the period, not only the first', async ({ page }) => {
  // 450 of $1.01 on top of the month: three pages of 200
  const many = Array.from({ length: 450 }, (_, n) =>
    row(1000 + n, '2026-12-05', 2, 101, 'cash', null),
  );
  await serve(page, [...many, ...MONTH]);
  await openExpenses(page);
  await expect(total(page)).toHaveText('$21,824.51');
  await expect(rows(page)).toHaveCount(456);
  await expect(listTotal(page)).toHaveText('Total$21,824.51');
});

test('the dates change everything, stay in the address, and a half-typed one waits', async ({
  page,
}) => {
  const api = await serve(page, [...OLD, ...MONTH]);
  await openExpenses(page);
  await expect(total(page)).toHaveText('$21,370.01');
  const from = page.getByLabel('Desde');
  const asked = api.asked();
  await from.fill('0202-11-01');
  await expect(page.getByRole('alert')).toHaveCount(0); // still typing
  await from.blur();
  await expect(page.getByRole('alert')).toHaveText('Elige una fecha');
  await from.fill('2026-12-31');
  await expect(page.getByRole('alert')).toHaveText('La fecha final va antes que la inicial');
  await expect(total(page)).toHaveText('$21,370.01');
  expect(api.asked()).toBe(asked);

  await from.fill('2026-11-01');
  await page.getByLabel('Hasta').fill('2026-11-30');
  await expect(page.getByRole('heading', { name: 'Gastos, 1 – 30 nov 2026' })).toBeVisible();
  await expect(total(page)).toHaveText('$99.00');
  await type(page).selectOption({ label: 'Limpieza' });
  const query = new URL(page.url()).searchParams;
  expect([...query.keys()].sort()).toEqual(['gastos_desde', 'gastos_hasta', 'gastos_tipo']);

  // the demo session lives in memory: after a reload, sign in again
  await page.reload();
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goToExpenses(page);
  await expect(from).toHaveValue('2026-11-01');
  await expect(type(page)).toHaveValue(id(2));
  await expect(listTotal(page)).toHaveText('Total de Limpieza$99.00');
});

test('dates that do not load say so, with nothing of the old ones left', async ({ page }) => {
  await serve(page, [...OLD, ...MONTH]);
  await openExpenses(page);
  let down = true;
  await page.route(/\/v1\/finance\/expenses\?.*start=2026-11/, (route) =>
    down ? route.abort() : route.fallback(),
  );
  await page.getByLabel('Desde').fill('2026-11-01');
  await expect(page.getByRole('alert')).toContainText('No pudimos cargar los gastos');
  await expect(sheet(page)).toHaveCount(0);
  down = false;
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(total(page)).toHaveText('$21,469.01');
});

/** What moves in the list and the bar in the frames after a filter. */
async function filmFilter(page: Page, label: string) {
  const film = page.evaluate(async () => {
    const seen = { slides: 0, fades: 0, longest: 0, ghosts: 0 };
    const until = performance.now() + 500;
    while (performance.now() < until) {
      await new Promise(requestAnimationFrame);
      seen.ghosts = Math.max(seen.ghosts, document.querySelectorAll('.moving-rows-out').length);
      for (const each of document.getAnimations()) {
        const effect = each.effect;
        if (!(effect instanceof KeyframeEffect)) continue;
        if (effect.target?.closest('.expenses-sheet') == null) continue;
        seen.longest = Math.max(seen.longest, Number(effect.getComputedTiming().duration));
        if (effect.target.matches('.expense-row, .expenses-total'))
          seen[effect.getKeyframes()[0]?.transform === undefined ? 'fades' : 'slides'] += 1;
      }
    }
    return seen;
  });
  await type(page).selectOption({ label });
  return film;
}

test('what goes fades, the rest moves up in 250 ms, and nothing is left behind', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1180, height: 1100 }); // every row in view
  await serve(page, MONTH);
  await openExpenses(page);
  await animationsEnded(page);
  const seen = await filmFilter(page, 'Insumos varios');
  expect(seen.ghosts).toBe(4);
  expect(seen.slides).toBeGreaterThan(3);
  expect(seen.fades).toBeGreaterThan(3);
  expect(seen.longest).toBe(250);
  await expect(page.locator('.moving-rows-out')).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);

  // one filter after another, with no wait: the last one wins
  await type(page).selectOption({ label: 'Limpieza' });
  await type(page).selectOption({ label: 'Mantenimiento' });
  await type(page).selectOption({ label: 'Limpieza' });
  await animationsEnded(page);
  await expect(page.locator('.moving-rows-out')).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
});

test('with less motion a filter changes everything at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await serve(page, MONTH);
  await openExpenses(page);
  const seen = await filmFilter(page, 'Limpieza');
  expect(seen).toMatchObject({ slides: 0, fades: 0, ghosts: 0 });
  expect(seen.longest).toBeLessThan(1);
});

test('an expense recorded here can change its amount; one changed elsewhere says so', async ({
  page,
}) => {
  await serve(page, MONTH);
  await openExpenses(page);
  await page.getByRole('button', { name: /^Pintura/ }).click();
  const panel = page.getByRole('dialog', { name: 'Cambiar gasto' });
  await expect(panel.getByTestId('expense-amount')).toHaveText('$5,000.00');
  await panel.getByRole('button', { name: 'Borrar' }).click();
  const sent = page.waitForRequest((r) => r.method() === 'PATCH');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  expect((await sent).postDataJSON()).toEqual({ version: 1, amount: 50_000 });
  await expect(total(page)).toHaveText('$16,870.01');

  // somebody else changes its amount while the panel is open
  await page.getByRole('button', { name: /^Servilletas/ }).click();
  await panel.getByText('Más detalles').click();
  await panel.getByLabel('Nota').fill('Servilletas y popotes');
  let version = 1;
  await page.route('**/v1/finance/expenses/*', (route) => {
    const theirs = { ...row(3, '2026-12-10', 3, 77_700, 'cash', 'Servilletas'), version: 2 };
    if (route.request().method() === 'GET') return route.fulfill({ json: theirs });
    const body = route.request().postDataJSON() as { version: number };
    version = body.version;
    return version === 2
      ? route.fulfill({ json: { ...theirs, ...body, version: 3 } })
      : route.fulfill({
          status: 409,
          json: {
            error: { code: 'version_conflict', message: 'x', message_es: 'Este gasto cambió.' },
          },
        });
  });
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Este gasto cambió.');
  await expect(panel.getByTestId('expense-amount')).toHaveText('$777.00');
  await expect(panel.getByLabel('Nota')).toHaveValue('Servilletas y popotes');
  const again = page.waitForRequest((r) => r.method() === 'PATCH');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  expect((await again).postDataJSON()).toEqual({
    version: 2,
    description: 'Servilletas y popotes',
  });
  await expect(panel).toBeHidden();
  await expect(rows(page).filter({ hasText: 'popotes' })).toContainText('$777.00');
});

test('a change whose answer is lost is not blamed on somebody else, and the total is right', async ({
  page,
}) => {
  await serve(page, MONTH);
  await openExpenses(page);
  let stored: Row = { ...row(2, '2026-12-04', 1, 500_000, 'cash', 'Pintura') };
  let lose = true;
  await page.route('**/v1/finance/expenses/*', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: stored });
    const body = route.request().postDataJSON() as Partial<Row>;
    if (body.version !== stored.version)
      return route.fulfill({
        status: 409,
        json: {
          error: { code: 'version_conflict', message: 'x', message_es: 'Este gasto cambió.' },
        },
      });
    stored = { ...stored, ...body, version: stored.version + 1 };
    if (lose) return route.abort(); // stored, and its answer never arrives
    return route.fulfill({ json: stored });
  });
  // the list says what is stored
  await page.route(/\/v1\/finance\/expenses\?/, (route) =>
    route.fulfill({
      json: { items: MONTH.map((e) => (e.id === stored.id ? stored : e)), next_cursor: null },
    }),
  );
  const panel = page.getByRole('dialog', { name: 'Cambiar gasto' });
  const save = panel.getByRole('button', { name: 'Guardar' });

  // closed without a retry: the list is read again
  await page.getByRole('button', { name: /^Pintura/ }).click();
  await panel.getByRole('button', { name: 'Borrar' }).click();
  await save.click();
  await expect(panel.getByRole('alert')).toHaveText(
    'No pudimos guardar el gasto. Intenta de nuevo.',
  );
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await panel.getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(total(page)).toHaveText('$16,870.01');

  // retried: the first try is what the server has
  await page.getByRole('button', { name: /^Pintura/ }).click();
  await panel.getByRole('button', { name: 'Borrar' }).click();
  await save.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  lose = false;
  await save.click();
  await expect(panel).toBeHidden();
  await expect(total(page)).toHaveText('$16,420.01');

  // put back before the retry: the server has another amount, so it is not said to be saved
  lose = true;
  await page.getByRole('button', { name: /^Pintura/ }).click();
  await panel.getByRole('button', { name: 'Borrar' }).click(); // $50.00 to $5.00
  await panel.getByText('Más detalles').click();
  await panel.getByLabel('Nota').fill('Pintura azul');
  await save.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByRole('button', { name: '0', exact: true }).click(); // $50.00 again
  await expect(panel.getByTestId('expense-amount')).toHaveText('$50.00');
  lose = false;
  await save.click();
  await expect(panel.getByRole('alert')).toHaveText('Este gasto cambió.');
  await expect(panel.getByTestId('expense-amount')).toHaveText('$5.00');
});

test('a new expense whose answer is lost is in the total once the panel closes', async ({
  page,
}) => {
  await serve(page, MONTH);
  await openExpenses(page);
  let made = false;
  await page.route(/\/v1\/finance\/expenses(\?|$)/, (route) => {
    if (route.request().method() === 'POST') {
      made = true;
      return route.abort(); // stored, and its answer never arrives
    }
    const items = made ? [row(60, '2026-12-21', 1, 8_000, 'cash', null), ...MONTH] : MONTH;
    return route.fulfill({ json: { items, next_cursor: null } });
  });
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nuevo gasto' });
  for (const d of ['8', '0', '0', '0'])
    await panel.getByRole('button', { name: d, exact: true }).click();
  await panel.getByRole('button', { name: 'Mantenimiento' }).click();
  await panel.getByRole('button', { name: 'Efectivo' }).click();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await panel.getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(total(page)).toHaveText('$21,450.01');
});

test('one deleted elsewhere leaves the total, and another year says so', async ({ page }) => {
  let gone = false;
  const last = row(8, '2025-12-04', 1, 10_000, 'cash', 'Focos');
  await serve(page, []);
  await page.route(/\/v1\/finance\/expenses\?/, (route) =>
    route.fulfill({
      json: { items: [...(gone ? [] : [last]), ...MONTH], next_cursor: null },
    }),
  );
  await openExpenses(page);
  await page.getByLabel('Desde').fill('2025-12-01');
  await expect(rows(page).last()).toContainText('4 dic 2025');
  await expect(rows(page).first()).not.toContainText('2026');
  await page.route('**/v1/finance/expenses/*', (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: 'not_found', message: 'x', message_es: 'Este gasto ya no existe.' } },
    }),
  );
  await page.getByRole('button', { name: /^Focos/ }).click();
  const panel = page.getByRole('dialog', { name: 'Cambiar gasto' });
  await panel.getByRole('button', { name: 'Borrar' }).click();
  gone = true;
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Este gasto ya no existe.');
  await expect(total(page)).toHaveText('$21,370.01');
});

test('C6: one of other dates is not said to be hidden by filters nobody set', async ({ page }) => {
  await serve(page, MONTH);
  await openExpenses(page);
  await type(page).selectOption({ label: 'Limpieza' });
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const panel = page.getByRole('dialog', { name: 'Nuevo gasto' });
  for (const d of ['8', '0', '0', '0'])
    await panel.getByRole('button', { name: d, exact: true }).click();
  await panel.getByRole('button', { name: 'Mantenimiento' }).click();
  await panel.getByRole('button', { name: 'Efectivo' }).click();
  await panel.getByText('Más detalles').click();
  await panel.getByLabel('Fecha').fill('2026-11-12');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  const note = page.getByText(
    'Se guardó un gasto de $80.00 del 12 nov. Está fuera de estas fechas.',
  );
  await expect(note).toBeVisible();
  await clear(page).click();
  await expect(note).toBeVisible();
  await expect(total(page)).toHaveText('$21,370.01');
  await page.getByLabel('Desde').fill('2026-11-01');
  await expect(note).toHaveCount(0);
  await expect(total(page)).toHaveText('$21,450.01');
  // both dates are in the address: they mean the same next month
  expect(new URL(page.url()).search).toBe('?gastos_desde=2026-11-01&gastos_hasta=2026-12-21');
});
