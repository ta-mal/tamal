import { expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1757 (proposed, recommended default "ventas-hoy"; waiter loop r36): at 11 p.m. the manager
 * taps "Ventas de hoy" on the tablet's rail (1 tap) and reads the day's total, each hour and
 * each waiter with her tips, every figure the server's (`GET /v1/reports/sales`, `group_by`
 * `hour` and `staff`, no dates: the server decides which business day it is). A cashier has no
 * such entry. Marisol is the manager (PIN 1111), Beto the cashier (PIN 2222).
 *
 * The shared mock never resets and other workers sell at the same time, so the screen is
 * checked against the answers it was given (read off the network), never against a fixed sum.
 * Each test pairs a tablet of its own and adds nothing to the shared data.
 */

const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (centavos: number) => PESOS.format(centavos / 100);

interface Row {
  key: string;
  label: string;
  net_sales: number;
  tickets?: number | null;
  tips?: number | null;
  dish_refunds?: number | null;
}
interface Report {
  start: string;
  end: string;
  rows: Row[];
  total: Row;
}

// TM-2030: the screen shows each figure less what dish refunds gave back (another worker may
// have refunded a dish today on the shared mock)
const sold = (r: Row) => r.net_sales - (r.dish_refunds ?? 0);

const answerOf = (page: Page, group: 'hour' | 'staff') =>
  page.waitForResponse(
    (r) => r.url().includes('/v1/reports/sales') && r.url().includes(`group_by=${group}`),
  );

test.describe('A manager sees today’s sales on the tablet (#1757)', () => {
  test('the total, each hour and each waiter with tips, from the server, in one tap', async ({
    page,
  }) => {
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    const hourAnswer = answerOf(page, 'hour');
    const staffAnswer = answerOf(page, 'staff');
    await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
    const [hourResponse, staffResponse] = await Promise.all([hourAnswer, staffAnswer]);
    expect(hourResponse.status()).toBe(200);
    // the tablet sends no day: the server's clock and the corte's cutoff decide it
    expect(hourResponse.url()).not.toContain('start=');
    expect(hourResponse.url()).not.toContain('end=');
    const byHour = (await hourResponse.json()) as Report;
    const byStaff = (await staffResponse.json()) as Report;

    const screen = page.getByTestId('today');
    await expect(page.getByTestId('today-updated')).toBeVisible(); // settled: the answer is drawn
    await expect(page.getByTestId('today-total')).toHaveText(money(sold(byHour.total)));
    await expect(page.getByTestId('today-tips')).toHaveText(
      `Propinas ${money(byHour.total.tips ?? 0)}`,
    );
    const refunds = byHour.total.dish_refunds ?? 0;
    if (refunds > 0) {
      await expect(page.getByTestId('today-refunds')).toHaveText(`Devoluciones −${money(refunds)}`);
    } else {
      await expect(page.getByTestId('today-refunds')).toHaveCount(0);
    }
    await expect(page.getByTestId('today-day')).toContainText('Día de trabajo:');
    if (byHour.rows.length === 0) {
      await expect(page.getByTestId('today-none')).toHaveText('Todavía no hay ventas hoy.');
    } else {
      const hours = page.getByTestId('today-hours').locator('li');
      await expect(hours).toHaveCount(byHour.rows.length);
      for (const [i, row] of byHour.rows.entries()) {
        await expect(hours.nth(i)).toHaveAttribute('data-hour', row.key);
        await expect(hours.nth(i)).toContainText(money(sold(row)));
      }
    }
    for (const row of byStaff.rows) {
      const line = screen.locator(`[data-staff-id="${row.key}"]`);
      await expect(line).toContainText(row.label);
      await expect(line).toContainText(money(sold(row)));
      await expect(line).toContainText(`propinas ${money(row.tips ?? 0)}`);
    }
  });

  test('a cashier has no "Ventas de hoy"', async ({ page }) => {
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    const nav = navigation(page);
    await expect(nav.getByRole('button', { name: 'Caja' })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Ventas de hoy' })).toHaveCount(0);
  });
});
