import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156): a Salida of more than
 * the drawer holds follows Retiro's rule (#1656): the sheet shows the cash now and warns while
 * typing, it is saved as typed (never refused), and the corte marks it under its line. Marisol,
 * the manager (PIN 1111), sees the drawer. The test pairs a tablet of its own and opens its own
 * shift, which keeps what it writes (`keepSalesOnTablet`), so the shared mock is untouched.
 */

async function openShift(page: Page, float: string, who = 'Marisol', pin = '1111'): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who, pin);
  await expect(page.getByRole('heading', { name: `Hola, ${who}` })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

test('a Salida of 900 on a $500.00 drawer warns, is saved, and the corte marks it', async ({
  page,
}) => {
  await openShift(page, '500');
  const now = page.getByTestId('cash-now');
  await expect(now).toContainText('$500.00');

  await page.getByRole('button', { name: 'Salida de efectivo' }).click();
  const sheet = page.getByRole('dialog', { name: 'Salida de efectivo' });
  await expect(sheet).toContainText('Efectivo en caja ahora: $500.00');
  const warning = sheet.getByTestId('cash-out-over');
  await sheet.getByLabel('Monto').fill('90');
  await expect(warning).toHaveCount(0);
  await sheet.getByLabel('Monto').fill('900');
  await expect(warning).toHaveText(
    'Es más de lo que hay en caja ($500.00). Se guarda y queda marcado en el corte.',
  );
  const reason = sheet.getByLabel('Motivo');
  await expect(reason.locator('option').nth(1)).toBeAttached(); // the location's reasons came
  await reason.selectOption({ label: 'Compra de insumos' });
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet).toBeHidden();
  // saved as typed: nothing refused it
  await expect(now).toContainText('-$400.00');
  await expect(page.getByTestId('cash-row')).toContainText('$900.00');

  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
  await expect(counting).toBeVisible();
  await counting.getByLabel('Cuántos $100.00').fill('1');
  await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-expected')).toHaveText('-$400.00');
  const ticket = page.getByTestId('cash-ticket');
  // a long line wraps on the paper: read it as one line of words; the mark is under the Salida
  await expect
    .poll(async () => ((await ticket.textContent()) ?? '').replace(/\s+/g, ' '))
    .toMatch(
      /Salida Compra de \$900\.00 insumos Registró Marisol Revisa esta salida: sin ella el efectivo esperado no quedaría bajo cero \(quedó \$400\.00 bajo cero\)\./,
    );
});

test('a cashier gets no figure and no warning while typing, and words with no amount after the save (#1666)', async ({
  page,
}) => {
  await openShift(page, '500', 'Beto', '2222');
  await expect(page.getByTestId('cash-now')).toHaveCount(0);
  await page.getByRole('button', { name: 'Salida de efectivo' }).click();
  const sheet = page.getByRole('dialog', { name: 'Salida de efectivo' });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Monto').fill('900');
  const reason = sheet.getByLabel('Motivo');
  await expect(reason.locator('option').nth(1)).toBeAttached(); // the location's reasons came
  await reason.selectOption({ label: 'Compra de insumos' });
  await expect(sheet.getByTestId('cash-out-over')).toHaveCount(0);
  await expect(sheet).not.toContainText('Efectivo en caja ahora');
  await expect(sheet).not.toContainText('$500.00');
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('cash-out-over-saved')).toHaveText(
    'La salida fue de más de lo que debería haber en caja. Se guardó y queda marcada en el corte.',
  );
});
