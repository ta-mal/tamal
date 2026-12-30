import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { pickPeriod } from './finance-helpers';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The sales goals on Resumen's chart and their form (#1357), against the mock API. Its demo week
 * sold $83,864 on Monday 30 November and $100,636 on Tuesday 1 December; its PUT echoes without
 * storing. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

/** The list, not the PUT of one branch. */
const LIST = /\/v1\/finance\/sales-goals(\?|$)/;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function openSummary(page: Page): Promise<void> {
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
  await expect(page.getByTestId('chart-bars')).toBeVisible();
}

/** Centro alone, with the same goal from Monday to Sunday except where said. */
async function goals(page: Page, amounts: number[]): Promise<void> {
  await page.route(LIST, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { location_id: string }[] };
    await route.fulfill({
      response,
      json: {
        ...body,
        items: [
          {
            location_id: body.items[0]?.location_id,
            goals: amounts.map((amount, i) => ({ weekday: i + 1, amount })),
          },
        ],
      },
    });
  });
}

const day = (page: Page, date: string) => page.locator(`.finance-bar[data-date="${date}"]`);

test('"Todas" draws a day only when every branch has a goal for it', async ({ page }) => {
  await openSummary(page);
  // Monday: $18,000 + $15,000. Tuesday: the second branch has none.
  await expect(day(page, '2026-11-30')).toHaveAttribute('data-goal', '3300000');
  await expect(day(page, '2026-11-30')).toContainText('✓ Meta');
  await expect(day(page, '2026-12-01')).not.toHaveAttribute('data-goal');
  // a week says it on its bars
  await expect(page.getByTestId('chart-goals')).toHaveCount(0);
  await page.getByRole('button', { name: 'Utilidad', exact: true }).click();
  await expect(page.locator('.finance-bar-goal')).toHaveCount(0);
});

test('a month, with no line per day, says the goals in one sentence', async ({ page }) => {
  // the mock gives its whole $184,500 to the month's only day so far
  await goals(page, Array<number>(7).fill(9_000_000));
  await openSummary(page);
  await pickPeriod(page, 'Mes');
  await expect(page.getByTestId('chart-goals')).toHaveText('Llegaste 1 de 1 día · 205% de la meta');
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`goals at ${name}`, () => {
    test.use({ viewport: size });

    test('says who reached the goal and keeps it inside the chart', async ({ page }) => {
      // Monday short, Tuesday reached, the rest of the week above every bar
      await goals(page, [9_000_000, 9_000_000, ...Array<number>(5).fill(20_000_000)]);
      await openSummary(page);
      await expect(day(page, '2026-11-30')).toContainText('Faltó $6,136');
      await expect(day(page, '2026-12-01')).toContainText('✓ Meta');
      await expect(page.getByTestId('chart-goals')).toHaveCount(0);
      const chart = await page.getByTestId('chart-bars').boundingBox();
      const line = await day(page, '2026-12-06').locator('.finance-bar-goal').boundingBox();
      if (chart === null || line === null) throw new Error('missing boxes');
      expect(line.y).toBeGreaterThanOrEqual(chart.y);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      if (name === 'phone') {
        // no value sits over a bar: they are read below the chart
        await expect(page.locator('.finance-bar-value').first()).toBeHidden();
        await expect(page.getByTestId('chart-legend')).toContainText('Hoy: $100,636');
      } else await expect(page.getByTestId('chart-legend')).toBeHidden();
      expect(
        (await new AxeBuilder({ page }).include('.finance-lead').analyze()).violations,
      ).toEqual([]);
      if (SHOTS !== undefined) {
        await page.screenshot({ path: `${SHOTS}/1357-resumen-${name}.png`, fullPage: true });
        // the screen scrolls inside the frame: the chart on its own, whole
        await page
          .locator('.finance-chart')
          .screenshot({ path: `${SHOTS}/1357-chart-${name}.png` });
      }
    });

    test('the form shows the week beside each goal and saves it whole', async ({ page }) => {
      await openSummary(page);
      await page.getByRole('button', { name: 'Metas', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Metas de venta' });
      await expect(form).toContainText('Sin IVA');
      await expect(form).toContainText('cómo se comparan las semanas pasadas');
      await expect(form.getByLabel('Lunes')).toHaveValue('$18,000');
      await expect(form.getByLabel('Lunes')).toHaveAccessibleDescription('Esta semana: $83,864');
      await expect(form.getByLabel('Domingo')).toHaveAccessibleDescription('Esta semana: —');
      await expect(form.getByTestId('goals-total')).toHaveText('$190,000');
      // the window fades in (#1372): its contrast is measured once it is still
      await form.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      expect((await new AxeBuilder({ page }).include('.pos-sheet').analyze()).violations).toEqual(
        [],
      );
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/1357-metas-${name}.png` });

      await form.getByLabel('Martes').fill('cero');
      await form.getByRole('button', { name: 'Guardar metas' }).click();
      await expect(form.getByRole('alert')).toContainText('mayor que cero');

      await form.getByLabel('Lunes').fill('90,000');
      await form.getByLabel('Martes').fill('');
      const sent = page.waitForRequest((r) => r.method() === 'PUT');
      await form.getByRole('button', { name: 'Guardar metas' }).click();
      const request = await sent;
      expect(request.url()).toMatch(/\/v1\/finance\/sales-goals\/[0-9a-f-]{36}$/);
      expect((request.postDataJSON() as { goals: unknown[] }).goals).toEqual(
        [
          [1, 9_000_000],
          [3, 2_200_000],
          [4, 2_400_000],
          [5, 3_400_000],
          [6, 4_200_000],
          [7, 3_000_000],
        ].map(([weekday, amount]) => ({ weekday, amount })),
      );
      await expect(page.getByText('Metas guardadas')).toBeVisible();
      await expect(form).toHaveCount(0);
      // the second branch still has Monday, so "Todas" says the sum of the new week
      await expect(day(page, '2026-11-30')).toHaveAttribute('data-goal', '10500000');
    });
  });
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`a day short beside today, on a ${name}`, () => {
    test.use({ viewport: size });

    test('today says how it goes, and does not run into the other', async ({ page }) => {
      await goals(page, Array<number>(7).fill(20_000_000));
      await openSummary(page);
      // "Para revisar" beside the chart narrows it on a laptop: the short words then
      const beside = (await page.locator('.finance-missing').count()) > 0;
      const marks = page.locator('.finance-bar-mark');
      await expect(marks).toHaveCount(2);
      const [a, b] = await Promise.all([marks.nth(0).boundingBox(), marks.nth(1).boundingBox()]);
      if (!a || !b) throw new Error('missing boxes');
      expect(a.x + a.width).toBeLessThanOrEqual(b.x);
      await expect(marks.first()).toContainText('Faltó');
      await expect(marks.nth(1)).toHaveText(
        name === 'phone' || beside ? /Van\s*50%/ : /Van \$100,636\s*de \$200,000/,
        {
          useInnerText: true,
        },
      );
      await expect(page.getByTestId('chart-days')).toContainText('la meta de hoy es $200,000');
      if (SHOTS !== undefined) {
        await page.locator('.finance-chart').screenshot({ path: `${SHOTS}/1388-${name}.png` });
      }
    });
  });
}

test('the goals window fades as it opens and never moves, and stays still with reduced motion (#1372, #1520)', async ({
  page,
}) => {
  await openSummary(page);
  // #1520: a window that rises moves its buttons under a tap, which is then lost
  const keyframes = await page.evaluate(() =>
    [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule) => rule instanceof CSSKeyframesRule && rule.name === 'goals-in')
      .map((rule) => rule.cssText),
  );
  expect(keyframes).toHaveLength(1);
  expect(keyframes[0]).not.toMatch(/transform|translate/);
  const motion = async () => {
    await page.getByRole('button', { name: 'Metas', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Metas de venta' });
    await expect(form).toBeVisible();
    const names = await form.evaluate((el) => [
      getComputedStyle(el).animationName,
      getComputedStyle(el, '::backdrop').animationName,
    ]);
    await form.getByRole('button', { name: 'Cancelar' }).click();
    await expect(form).toHaveCount(0);
    return names;
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await motion()).toEqual(['goals-in', 'goals-dim']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await motion()).toEqual(['none', 'none']);
  // the redesign's panel slides instead (#2053)
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const expense = page.getByRole('dialog', { name: 'Nuevo gasto' });
  await expect(expense).toHaveCSS('animation-name', 'slide-panel-in');
  await expense.getByRole('button', { name: 'Cerrar' }).click();
  // every other window of Finanzas opens the same way (#1398)
  await page.getByRole('tab', { name: 'Costos fijos' }).click();
  await page.getByRole('button', { name: /Nuevo costo fijo/ }).click();
  const cost = page.locator('dialog.pos-sheet');
  await expect(cost).toBeVisible();
  const name = () => cost.evaluate((el) => getComputedStyle(el).animationName);
  expect(await name()).toBe('goals-in');
  // the same sheet outside Finanzas (the POS) stays still, so no tap is lost (#1332)
  await page.locator('.ledger-home').evaluate((el) => {
    el.classList.remove('ledger-home');
  });
  expect(await name()).toBe('none');
});

test('the goals failing leaves the rest of Resumen', async ({ page }) => {
  await page.route(LIST, (route) => route.fulfill({ status: 500 }));
  await openSummary(page);
  await expect(page.getByTestId('profit')).toHaveText('$79,523');
  await expect(page.getByTestId('chart-goals')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Metas', exact: true })).toHaveCount(0);
});
