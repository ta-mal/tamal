import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): a cashier counts
 * the drawer without knowing what it should hold. Beto (the cashier, PIN 2222) never sees
 * "Efectivo en caja ahora" on Caja, on the drop sheet or before the count; "Todo menos fondo"
 * still drops all but the float, saying the amount only once saved (in the list of movements); a
 * drop of more than the drawer held is said in words with no amount, after it is saved. The
 * close still shows "Debía haber" beside what he counted. The manager's Caja, with the figures,
 * is `safe-drop.spec.ts`. Each test pairs a tablet of its own, which keeps what it writes
 * (`keepSalesOnTablet`), so the shared mock is untouched.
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

/** Caja with no figure of the drawer: no "Efectivo en caja ahora", whatever it holds. */
async function blindCaja(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Retiro a caja fuerte' })).toBeVisible();
  await expect(page.getByTestId('cash-now')).toHaveCount(0);
  await expect(page.locator('.cash')).not.toContainText('Efectivo en caja ahora');
}

test.describe('a cashier counts blind (#1666)', () => {
  test('Caja and the drop sheet show no drawer figure; "Todo menos fondo" drops all but the float', async ({
    page,
  }) => {
    await openShift(page, '1000');
    await blindCaja(page);
    await page.getByRole('button', { name: 'Entrada de efectivo' }).click();
    const move = page.getByRole('dialog', { name: 'Entrada de efectivo' });
    await move.getByLabel('Monto').fill('750');
    await move.getByLabel('Motivo').selectOption({ label: 'Cambio' });
    await move.getByRole('button', { name: 'Guardar' }).click();
    await expect(move).toBeHidden();
    await expect(page.getByTestId('cash-row')).toHaveCount(1);
    await blindCaja(page);

    await page.getByRole('button', { name: 'Retiro a caja fuerte' }).click();
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toContainText('No es un gasto.');
    await expect(sheet).not.toContainText('Efectivo en caja ahora');
    // all but the $1,000.00 float is $750.00: offered, but not said
    const rest = sheet.getByRole('button', { name: 'Todo menos fondo', exact: true });
    await expect(rest).toBeVisible();
    await expect(sheet).not.toContainText('$750.00');
    await expect(sheet).not.toContainText('$1,750.00');
    await rest.click();
    await expect(rest).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.getByTestId('safe-drop-over')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Confirmar' }).click();
    await expect(sheet).toBeHidden();

    // saved: the list of movements says what left, and Caja still no figure
    const drop = page.getByTestId('cash-row').filter({ hasText: 'Retiro a caja fuerte' });
    await expect(drop).toHaveCount(1);
    await expect(drop).toContainText('$750.00');
    await blindCaja(page);

    // the count is blind, and the close says what there should have been beside what he counted
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(counting).toBeVisible();
    await expect(counting).not.toContainText('Debía haber');
    await expect(counting).not.toContainText('Efectivo en caja ahora');
    await counting.getByLabel('Cuántos $500.00').fill('2');
    await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
    await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$1,000.00');
  });

  test('a drop of more than the drawer held is said in words, with no amount, once saved', async ({
    page,
  }) => {
    await openShift(page, '800');
    await page.getByRole('button', { name: 'Retiro a caja fuerte' }).click();
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toBeVisible();
    // $800.00 is not offered as "Todo menos fondo": the float is all there is
    await expect(sheet.getByRole('button', { name: /Todo menos fondo/ })).toHaveCount(0);
    await sheet.getByLabel('Otro monto').fill('1000');
    // no warning while typing: one that came and went would tell the drawer by trying amounts
    await expect(sheet.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
    await expect(sheet.getByTestId('safe-drop-over')).toHaveCount(0);
    await expect(sheet).not.toContainText('$800.00');
    await sheet.getByRole('button', { name: 'Confirmar' }).click();
    await expect(sheet).toBeHidden();

    const said = page.getByTestId('safe-drop-over-saved');
    await expect(said).toHaveText(
      'El retiro fue de más de lo que debería haber en caja. Se guardó y queda marcado en el corte.',
    );
    await expect(page.getByTestId('cash-row')).toContainText('$1,000.00');
    await blindCaja(page);
    await expect(page.locator('.cash')).not.toContainText('-$200.00');
  });
});
