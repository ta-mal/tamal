import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * A big tip (#858, proposed), against the mock API: a tip over 30 % of the check needs a manager's
 * PIN when the cashier may not discount; up to 30 % is taken as before. The mock is shared and
 * never reset, so every test makes its own dish, sells on a table of its own and keeps what it
 * sells on its own tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/** Beto, a cashier, with a 200-peso check on a table of his own, the payment sheet open. */
async function paying(page: Page): Promise<void> {
  const label = await giveOwnTable(page);
  const name = unique('Cabrito');
  await makeDish(page, name, 20000);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$200.00');
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  await sheet(page).getByRole('button', { name: 'Otra', exact: true }).click();
}

test.describe('a big tip needs a manager (#858)', () => {
  test('30 % exactly is taken with no PIN', async ({ page }) => {
    await paying(page);
    await sheet(page).getByLabel('Monto de la propina').fill('60');
    await sheet(page).getByLabel('Recibido').fill('300');
    await sheet(page).getByRole('button', { name: 'Cobrar $260.00' }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $40.00');
  });

  test('$61.00 asks for a manager: a wrong PIN keeps the payment unsaved, the right one takes it', async ({
    page,
  }) => {
    await paying(page);
    await sheet(page).getByLabel('Monto de la propina').fill('61');
    await sheet(page).getByLabel('Recibido').fill('300');
    await sheet(page).getByRole('button', { name: 'Cobrar $261.00' }).click();

    const ask = page.getByTestId('big-tip-sheet');
    await expect(ask).toBeVisible();
    await expect(page.getByText('La propina pasa del 30 % de la cuenta')).toBeVisible();
    await ask.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(ask).toContainText('PIN incorrecto');
    await typePin(page, '1111');

    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $39.00');
    await expect(page.getByTestId('big-tip-sheet')).toHaveCount(0);
  });

  test('a quick-cash bill with a big tip asks for the manager too, and the bills include the tip (#1136)', async ({
    page,
  }) => {
    await paying(page);
    await sheet(page).getByLabel('Monto de la propina').fill('61');
    // Cash typed that is too short must not change the bills: they come from $200.00 + $61.00.
    await sheet(page).getByLabel('Recibido').fill('100');
    await expect(sheet(page).locator('.pos-quick-cash .pos-chip')).toHaveText([
      'Exacto',
      '$300.00',
      '$500.00',
      '$1,000.00',
    ]);
    await sheet(page).getByRole('button', { name: '$300.00', exact: true }).click();

    const ask = page.getByTestId('big-tip-sheet');
    await expect(ask).toBeVisible();
    await ask.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $39.00');
  });

  test('a payment that fails after a quick-cash approval is forgotten: the typed one is saved (#1155)', async ({
    page,
  }) => {
    // The seam: the manager's proof is the last step before the payment is saved. When the test
    // arms it, the next proof fails once, so the tablet's own `pay` command rejects.
    await page.addInitScript(() => {
      const sign = crypto.subtle.sign.bind(crypto.subtle);
      crypto.subtle.sign = (...args: Parameters<SubtleCrypto['sign']>) => {
        const flags = window as unknown as { failProofOnce?: boolean };
        const [, , data] = args;
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        if (
          flags.failProofOnce === true &&
          new TextDecoder().decode(bytes).startsWith('tamal/pin-authorization/v2')
        ) {
          flags.failProofOnce = false;
          return Promise.reject(new Error('e2e: the proof failed once'));
        }
        return sign(...args);
      };
    });
    await paying(page);
    await sheet(page).getByLabel('Monto de la propina').fill('61');
    await sheet(page).getByLabel('Recibido').fill('100');
    // A bill: the tap takes the payment ($300.00 handed over for $261.00) and asks the manager.
    await sheet(page).getByRole('button', { name: '$300.00', exact: true }).click();
    const ask = page.getByTestId('big-tip-sheet');
    await expect(ask).toBeVisible();
    await ask.getByRole('radio', { name: 'Marisol' }).click();
    await page.evaluate(() => {
      (window as unknown as { failProofOnce: boolean }).failProofOnce = true;
    });
    await typePin(page, '1111');

    // The payment failed: nothing was saved, the sheet is back on its form with the alert.
    await expect(page.getByTestId('big-tip-sheet')).toHaveCount(0);
    await expect(sheet(page).getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('change-due')).toHaveCount(0);

    // The cashier now types another tip and another cash: those are what must be saved, not the
    // $300.00 the failed tap meant.
    await sheet(page).getByLabel('Monto de la propina').fill('70');
    await sheet(page).getByLabel('Recibido').fill('400');
    await sheet(page).getByRole('button', { name: 'Cobrar $270.00' }).click();
    await expect(ask).toBeVisible();
    await ask.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');

    // $400.00 for $270.00 is $130.00 of change (the old tap would have given $39.00).
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $130.00');
    await expect(
      page.getByRole('dialog', { name: 'Cobrado' }).locator('.pos-sheet-sub'),
    ).toHaveText('$270.00');
    // The sheet does not leave Mesas on its own.
    await page.waitForTimeout(1600);
    await expect(page.getByTestId('change-due')).toBeVisible();
  });

  test('going back changes the tip with nothing saved', async ({ page }) => {
    await paying(page);
    await sheet(page).getByLabel('Monto de la propina').fill('100');
    await sheet(page).getByLabel('Recibido').fill('300');
    await sheet(page).getByRole('button', { name: 'Cobrar $300.00' }).click();
    await page.getByRole('button', { name: 'Cambiar la propina' }).click();
    await expect(page.getByTestId('big-tip-sheet')).toHaveCount(0);
    await expect(sheet(page).getByLabel('Monto de la propina')).toHaveValue('100');
  });
});
