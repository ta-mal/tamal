import { expect, type Page, test } from './base';
import { enter, giveOwnTable, openPay, pairByLink } from './helpers';
import { addDish, makeDishes, OWNER, tableCard, unique } from './r8-logic-helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2153 (proposed, recommended default): a tablet whose clock runs 27 hours ahead stamps what it
 * sells with the server's clock (frozen at the PIN), so the sale lands on today, not tomorrow.
 * Beto sells 2 Corona on his own table and charges cash on that tablet; Marisol, on a tablet with
 * the right clock, sees the sale in Ventas de hoy, and Alertas tells her which tablet has the
 * hour wrong.
 *
 * The test pairs its own tablets, sells on a table only it has and makes its own dish (the menu
 * janitor archives it); the order it leaves on the shared mock is on that table alone.
 */

const HOUR = 3_600_000;

interface Report {
  rows: { label: string }[];
}

/** Counts the pulls: a gap of hours is taken when two answers agree. */
function countPulls(page: Page) {
  const heard = { pulls: 0 };
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/v1/pos/sync/pull') heard.pulls += 1;
  });
  return heard;
}

test('a tablet 27 h ahead sells today; the manager sees the sale and which tablet is off', async ({
  page,
  browser,
  baseURL,
}) => {
  const heard = countPulls(page);
  const label = await giveOwnTable(page);
  const dish = unique('Corona');
  await makeDishes(page, { [dish]: 5000 });
  await page.clock.install({ time: Date.now() + 27 * HOUR });
  await pairByLink(page);
  // the server measures the gap on the pulls; the PIN comes after it is known
  const from = heard.pulls;
  await expect.poll(() => heard.pulls - from, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);

  await enter(page, 'Beto', '2222');
  const note = page.getByTestId('clock-note');
  await expect(note).toContainText('La hora de esta tablet está mal (adelantada 27 h).');
  await expect(note).toContainText('Tus ventas se guardan con la hora correcta.');
  await tableCard(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await addDish(page, dish);
  await addDish(page, dish);
  await expect(page.getByTestId('order-total')).toHaveText('$100.00');
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('100');
  await pay.getByRole('button', { name: /^Cobrar \$/ }).click();
  await page.getByRole('button', { name: 'Listo' }).click();

  // the server counts the dish on today's business day (not tomorrow's), no date asked
  await expect
    .poll(
      async () => {
        const answer = await page.request.get('/v1/reports/sales?group_by=item', {
          headers: OWNER,
        });
        return ((await answer.json()) as Report).rows.some((r) => r.label === dish);
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  // a manager's tablet with the right clock
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  try {
    const manager = await context.newPage();
    await pairByLink(manager);
    await enter(manager, 'Marisol', '1111');
    const rail = navigation(manager);
    const today = manager.waitForResponse(
      (r) => r.url().includes('/v1/reports/sales') && r.url().includes('group_by=item'),
    );
    await rail.getByRole('button', { name: 'Ventas de hoy' }).click();
    const answer = (await (await today).json()) as Report;
    expect(answer.rows.some((r) => r.label === dish)).toBe(true);
    await expect(manager.getByTestId('today-updated')).toBeVisible();

    // TM-2054: Alertas is in the office's "Más"
    await rail.getByRole('button', { name: 'Negocio' }).click();
    await rail.getByRole('button', { name: /^Más/ }).click();
    await manager
      .getByRole('dialog', { name: 'Más', exact: true })
      .getByRole('button', { name: /^Alertas/ })
      .click();
    // the server names the person of the tablet's latest PIN session (Beto)
    await expect(
      manager.getByText('La tablet de Beto tiene la hora mal (27 h adelantada).').first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      manager.getByText('Sus ventas se guardan en el día de hoy.').first(),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
