import { expect, type Page, test } from './base';
import { openPay } from './helpers';
import {
  addDish,
  makeDishes,
  plugPrinter,
  startTablet,
  tableCard,
  ticket,
  unique,
} from './r8-logic-helpers';

/**
 * #1610 (waiter loop r12): an $85.00 bill, Tarjeta and 15 % ($12.75), and the terminal fails.
 * The card's tip does not follow the cashier to cash; a tip in the total is said in words; and a
 * card payment recorded before the terminal failed is undone with one tap and no PIN. Against
 * the shared mock: every dish, table and tablet is this test's own; the sales stay on the tablet.
 */

const pay = (page: Page) => page.locator('dialog[open]', { hasText: 'Forma de pago' });
const method = (page: Page, name: string) => pay(page).getByRole('radio', { name });
const chip = (page: Page, name: string | RegExp) =>
  pay(page).getByRole('button', { name, exact: true });

/** Beto's tablet with an $85.00 sent check on its own table, and its pay sheet open. */
async function paySheet(page: Page): Promise<string> {
  const dish = unique('Gringa');
  await makeDishes(page, { [dish]: 8500 });
  await plugPrinter(page);
  const label = await startTablet(page);
  await tableCard(page, label).click();
  await addDish(page, dish);
  await expect(page.getByTestId('order-total')).toHaveText('$85.00');
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(tableCard(page, label)).toContainText('$85.00');
  await tableCard(page, label).click();
  await openPay(page, page.getByRole('button', { name: 'Cobrar $85.00' }));
  await expect(method(page, 'Efectivo')).toBeChecked();
  return label;
}

test.describe('card to cash after the terminal failed (#1610)', () => {
  test('the card tip stays on the card: the $100 bill gives $15.00 back', async ({ page }) => {
    await paySheet(page);
    await method(page, 'Tarjeta').check();
    await expect(pay(page).getByTestId('card-first')).toHaveText(
      'Cobra primero en la terminal. Aquí solo se anota el pago.',
    );
    await chip(page, /^15%/).click();
    await expect(pay(page).getByTestId('pay-sum')).toHaveText(
      'Cuenta $85.00 + Propina $12.75 = $97.75',
    );
    await expect(pay(page).getByRole('button', { name: 'Cobrar $97.75' })).toBeVisible();

    await method(page, 'Efectivo').check();
    await expect(chip(page, 'Sin propina')).toHaveAttribute('aria-pressed', 'true');
    await expect(pay(page).getByTestId('pay-sum')).toHaveCount(0);
    await expect(pay(page).getByRole('button', { name: 'Cobrar $85.00' })).toBeVisible();
    await chip(page, '$100.00').click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $15.00');
    await expect(page.getByTestId('paid-tip')).toHaveCount(0);
  });

  test('a tip picked on cash is said on Cobrado beside the change', async ({ page }) => {
    await paySheet(page);
    await chip(page, /^15%/).click();
    await expect(pay(page).getByTestId('pay-sum')).toHaveText(
      'Cuenta $85.00 + Propina $12.75 = $97.75',
    );
    await chip(page, '$100.00').click();
    await expect(page.getByTestId('paid-tip')).toHaveText('Incluye propina $12.75');
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $2.25');
  });

  test('a card is undone on the Cobrado sheet only: after Listo no toast offers it', async ({
    page,
  }) => {
    const label = await paySheet(page);
    await method(page, 'Tarjeta').check();
    await pay(page).getByRole('button', { name: 'Cobrar $85.00' }).click();
    await expect(page.getByTestId('undo-charge-sheet')).toBeVisible();
    // Any toast "Deshacer cobro" added from now on is seen, even one that comes and goes.
    await page.evaluate(() => {
      const seen = window as unknown as { tamalUndoSeen?: boolean };
      seen.tamalUndoSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="undo-charge"]') !== null) {
          seen.tamalUndoSeen = true;
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.getByRole('button', { name: 'Listo', exact: true }).click();
    await expect(tableCard(page, label)).toContainText('Libre');
    // Well inside the card's minute: the floor settled (the table free, the toast area there),
    // and no "Deshacer cobro" was ever offered on it.
    await expect(page.getByTestId('undo-toast')).toBeAttached();
    await expect(tableCard(page, label)).toBeVisible();
    await expect(page.getByTestId('undo-charge')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { tamalUndoSeen?: boolean }).tamalUndoSeen),
    ).toBe(false);
  });

  test('on a phone the tip, the change and Listo are all in view', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await paySheet(page);
    await chip(page, /^15%/).click();
    await expect(pay(page).getByTestId('pay-sum')).toBeInViewport();
    await chip(page, '$100.00').click();
    await expect(page.getByTestId('paid-tip')).toBeInViewport();
    await expect(page.getByTestId('change-due')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Listo', exact: true })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('phone-cobrado.png') });
  });

  test('a card recorded before the terminal failed: one tap, no PIN, and cash is one more', async ({
    page,
  }) => {
    const label = await paySheet(page);
    await method(page, 'Tarjeta').check();
    await chip(page, /^15%/).click();
    await pay(page).getByRole('button', { name: 'Cobrar $97.75' }).click();
    await expect(page.getByTestId('paid-tip')).toHaveText('Incluye propina $12.75');
    await page.getByTestId('undo-charge-sheet').click();

    // No manager: the pay sheet asks for the $85.00 again, cash first, no tip.
    await expect(page.getByText(/PIN/)).toHaveCount(0);
    await expect(pay(page)).toContainText('Por cobrar $85.00');
    await expect(method(page, 'Efectivo')).toBeChecked();
    await expect(chip(page, 'Sin propina')).toHaveAttribute('aria-pressed', 'true');
    await chip(page, '$100.00').click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $15.00');
    await page.getByRole('button', { name: 'Listo', exact: true }).click();
    await expect(tableCard(page, label)).toContainText('Libre');
  });
});
