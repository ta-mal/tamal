import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  changeStatement,
  goFinance,
  openAccount,
  openSummary,
  pageOverflow,
} from './finance-helpers';
import { animationsEnded } from './shell-helpers';

/**
 * The full account of Finanzas (#1354, #2058), in a panel over Resumen, against the mock API: the
 * demo week's statement. Read only. Screenshots go where TAMAL_SHOTS_DIR says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

const account = (page: Page) => page.getByRole('dialog', { name: 'Cuenta completa' });
const lines = (page: Page) => page.getByTestId('breakdown').locator('tbody tr');
const text = async (page: Page) =>
  (await lines(page).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

for (const [name, size] of [
  ['small-phone', { width: 320, height: 640 }],
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`the full account at ${name}`, () => {
    test.use({ viewport: size });

    test('the profit opens every line with its % of the sales', async ({ page }) => {
      await openSummary(page);
      await openAccount(page);
      expect(new URL(page.url()).searchParams.get('vista')).toBe('desglose');
      expect(await text(page)).toEqual([
        'Ventas netas sin IVA 100.0% $184,500',
        'Costo de insumos 34.0% $62,800',
        'Merma 0.5% $860',
        'Utilidad bruta 65.5% $120,840',
        'Nómina 15.4% $28,500',
        'Gastos fijos ▸ 4.6% $8,517',
        'Gastos variables ▸ 0.7% $1,200',
        'Comisiones de tarjeta 1.7% $3,100',
        'Utilidad de operación antes de impuestos 43.1% $79,523',
      ]);
      await expect(account(page).locator('.board-rows > div')).toHaveText([
        'Cuentas1,312',
        'Ticket promedio$141',
        'Punto de equilibrio$58,603',
        'Costo primo50.0%',
      ]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      // nor does the table scroll inside its own box with the demo's figures
      const inner = await page
        .locator('.finance-table-wrap')
        .evaluate((e) => e.scrollWidth - e.clientWidth);
      expect(inner).toBeLessThanOrEqual(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/2058-cuenta-${name}.png` });
      await account(page).getByRole('button', { name: 'Cerrar' }).click();
      await expect(account(page)).toHaveCount(0);
      expect(new URL(page.url()).searchParams.has('vista')).toBe(false);
      await expect(page.getByRole('button', { name: /Cuenta completa$/ })).toBeFocused();
    });
  });
}

test('an old link to Desglose opens Resumen with the full account', async ({ page }) => {
  await page.goto('/gerente?periodo=mes&vista=desglose');
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goFinance(page);
  await expect(account(page).getByTestId('breakdown')).toBeVisible();
  await animationsEnded(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Resumen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Ver Mes' })).toBeVisible();
});

test('fixed and variable expenses open into their categories', async ({ page }) => {
  await openSummary(page);
  await openAccount(page);
  const fixed = page.getByRole('button', { name: /Gastos fijos/ });
  await expect(fixed).toHaveAttribute('aria-expanded', 'false');
  await fixed.press('Enter');
  await expect(fixed).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.is-detail th')).toHaveText(['Renta', 'Luz, agua y gas']);
  await fixed.press('Enter');
  await expect(page.locator('.is-detail')).toHaveCount(0);
  await page.getByRole('button', { name: /Gastos variables/ }).click();
  await expect(page.locator('.is-detail th')).toHaveText(['Mantenimiento']);
});

test('without the categories there is one Gastos row and no break-even', async ({ page }) => {
  await page.route('**/v1/finance/expense-categories*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: '{"error":{"code":"internal","message":"x","message_es":"Algo falló"}}',
    }),
  );
  await openSummary(page);
  await openAccount(page);
  await expect(page.locator('[data-row="expenses"] th')).toContainText('Gastos');
  await expect(page.locator('[data-row="fixed"]')).toHaveCount(0);
  await expect(account(page)).toContainText('Punto de equilibrio—');
});

test('a loss reads as a loss, only on its line', async ({ page }) => {
  await changeStatement(page, ({ total }) => {
    total.lines.net_profit = -250_000;
  });
  await openSummary(page);
  await openAccount(page);
  const loss = page.locator('[data-row="net_profit"]');
  await expect(loss).toContainText('Pérdida de operación');
  await expect(loss.locator('td').last()).toHaveText('−$2,500');
  await expect(page.locator('.finance-table .is-loss')).toHaveCount(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
