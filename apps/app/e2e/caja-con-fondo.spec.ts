import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, lockTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33): Caja says who opened
 * the drawer and when; the float only to who may reopen (it is one of the open drawer's figures,
 * #1666 "conteo-ciego"), and a manager reads who works today ("Hoy trabajan"), which the server
 * tells only her. Beto is the cashier (PIN 2222), Marisol the manager (PIN 1111). Each test pairs
 * a tablet of its own, which keeps what it writes (`keepSalesOnTablet`); the shared mock never
 * resets, so "Hoy trabajan" is read for the names this test signed in, not for an exact list.
 */

async function openShift(page: Page, float: string): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

/** A cash movement of `amount` pesos (`Entrada` or `Salida de efectivo`), saved and listed. */
async function move(page: Page, button: string, amount: string, rows: number): Promise<void> {
  await page.getByRole('button', { name: button }).click();
  const sheet = page.getByRole('dialog', { name: button });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Monto').fill(amount);
  const reason = sheet.getByLabel('Motivo');
  await expect(reason.locator('option').nth(1)).toBeAttached(); // the location's reasons came
  await reason.selectOption({ index: 1 });
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('cash-row')).toHaveCount(rows);
}

/** His own drop of a $500.00 chip, saved and listed. */
async function drop(page: Page, rows: number): Promise<void> {
  await page.getByRole('button', { name: 'Retiro a caja fuerte' }).click();
  const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
  await expect(sheet).toBeVisible();
  const chip = sheet.getByRole('button', { name: '$500.00', exact: true });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'Confirmar' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('cash-row')).toHaveCount(rows);
}

test.describe('Caja says who opened the drawer and, to a manager, with how much and who works (#1736)', () => {
  test('a cashier reads who opened and when, never the float nor the drawer, after drops and payouts', async ({
    page,
  }) => {
    await openShift(page, '1000');
    const opened = page.getByTestId('cash-opened');
    await expect(opened).toHaveText(/^Abrió Beto a las \d{2}:\d{2}/);

    // $1,000.00 float, $250.00 in, a $100.00 payout and his own $500.00 drop: the drawer should
    // hold $650.00. The float with the three rows would give it, so he sees no float at all
    await move(page, 'Entrada de efectivo', '250', 1);
    await move(page, 'Salida de efectivo', '100', 2);
    await drop(page, 3);
    await expect(opened).toHaveText(/^Abrió Beto a las \d{2}:\d{2}/);
    const caja = page.locator('.cash');
    await expect(caja).not.toContainText('$1,000.00');
    await expect(caja).not.toContainText('$650.00');
    await expect(caja).not.toContainText('Fondo inicial');
    await expect(page.getByTestId('cash-now')).toHaveCount(0);
    // who works today is a manager's: the tablet does not ask for him, the server refuses him
    await expect(page.getByTestId('cash-staff-today')).toHaveCount(0);
    await expect(caja).not.toContainText('Hoy trabaj');
  });

  test('a manager reads the float, who opened and when, and who works today', async ({ page }) => {
    await openShift(page, '500');
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await expect(page.getByTestId('cash-opened')).toHaveText(
      /^Fondo inicial \$500\.00 · abrió Beto \d{2}:\d{2}/,
    );
    const staff = page.getByTestId('cash-staff-today');
    await expect(staff).toHaveText(/^Hoy trabajan: /);
    await expect(staff).toContainText('Beto');
    await expect(staff).toContainText('Marisol');
  });
});
