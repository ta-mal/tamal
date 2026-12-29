import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, openPay, pairByLink } from './helpers';
import { add, makeDish, serverOrders, shareTable, type Shared, tile, unique } from './two-tablets';

/**
 * #1988 (waiter loop r96): two tablets have the same table. Tablet A (Ana) loses the network and
 * sends one more dish; tablet B (Beto) charges what it sees and closes the bill. The server keeps
 * the dish on the closed bill and flags it (it never refuses a sale that already happened). When
 * A is back, its panel says what was never charged; the closed bill and its card in Cuentas
 * cerradas say "Falta cobrar $85.00". The mock is shared: the table and dishes are this test's,
 * and the dishes leave the menu when it ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const opened: BrowserContext[] = [];
const dishIds: string[] = [];

async function tabletOf(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

test.describe('a dish rung offline after another tablet closed the bill (#1988)', () => {
  test.setTimeout(180_000);
  test.afterEach(async ({ page }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of dishIds.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('the waiter is told it was never charged; the closed bill and its card say Falta cobrar', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [cerveza, gringa] = [unique('Cerveza'), unique('Gringa de pastor')];
    dishIds.push(await makeDish(page, cerveza, 4500));
    dishIds.push(await makeDish(page, gringa, 8500));
    const cashier = await tabletOf(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    const waiter = await tabletOf(browser, baseURL, own, { name: 'Ana', pin: '3333' });

    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, cerveza);
    await waiter.getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(tile(cashier, own.label)).toContainText('$45.00', { timeout: 30_000 });

    // A loses the network and sends the Gringa; B, which never sees it, charges $45.00 and closes.
    await waiter.context().setOffline(true);
    await add(waiter, gringa);
    await waiter.getByRole('button', { name: 'Enviar (1)' }).click();
    await tile(cashier, own.label).click();
    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
    await expect(pay.getByRole('button', { name: 'Cobrar $45.00' })).toBeVisible();
    await pay.getByLabel('Recibido').fill('45');
    await pay.getByRole('button', { name: 'Cobrar $45.00' }).click();
    await cashier.getByRole('button', { name: 'Listo' }).click();
    await expect(tile(cashier, own.label)).toContainText('Libre', { timeout: 30_000 });
    await waiter.context().setOffline(false);

    // A: the panel says what was never charged, and that it was saved for the manager.
    const panel = waiter.getByTestId('closed-elsewhere');
    await expect(panel).toBeVisible({ timeout: 45_000 });
    await expect(panel.getByTestId('closed-elsewhere-due')).toHaveText(
      `Falta cobrar $85.00: 1 ${gringa}. No lo vuelvas a pedir ni a cobrar en otra cuenta.`,
    );
    await expect(panel).toContainText('Lo que agregaste aquí se guardó y el gerente lo revisa.');

    // The server kept the dish on the closed bill and flagged it: $85.00 still due.
    await expect
      .poll(
        async () =>
          (await serverOrders(page, own.id)).map((o) => {
            const totals = o.totals as { total: number; paid?: number; due?: number };
            return [
              o.status,
              totals.total,
              totals.paid,
              totals.due,
              o.flags.includes('sync_conflict'),
            ];
          }),
        { timeout: 30_000 },
      )
      .toEqual([['closed', 13000, 4500, 8500, true]]);

    // B: the closed check's card and the closed bill say Falta cobrar $85.00.
    const card = cashier
      .getByTestId('closed-checks')
      .locator('.pos-card', { hasText: `Mesa ${own.label}` });
    await expect(card.getByTestId('closed-check-due')).toHaveText('Falta cobrar $85.00', {
      timeout: 30_000,
    });
    await card.click();
    const account = cashier.getByTestId('closed-account');
    await expect(account.getByTestId('closed-total')).toHaveText('$130.00');
    await expect(account.getByTestId('closed-due')).toContainText('Falta cobrar $85.00');
    await expect(account.getByTestId('closed-due-amount')).toHaveText('$85.00');
  });
});
