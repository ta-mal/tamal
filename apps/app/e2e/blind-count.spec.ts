import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, lockTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): a cashier counts
 * the drawer without knowing what it should hold. Beto (the cashier, PIN 2222) never sees
 * "Efectivo en caja ahora" on Caja, on the drop sheet or before the count; #1669 (proposed,
 * "retiro-contado"): he is offered no "Todo menos fondo" and drops what he counts, and a drop
 * someone else made in his drawer shows him no amount until the count; a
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

/** Counts each tap, so the test says how many the drop took. */
function tapper() {
  let taps = 0;
  return {
    tap: async (target: Locator) => {
      await expect(target).toBeEnabled();
      await target.click();
      taps += 1;
    },
    count: () => taps,
  };
}

/** "Entrada de efectivo" of `amount` pesos, reason Cambio, saved and listed. */
async function cashIn(page: Page, amount: string): Promise<void> {
  await page.getByRole('button', { name: 'Entrada de efectivo' }).click();
  const move = page.getByRole('dialog', { name: 'Entrada de efectivo' });
  await move.getByLabel('Monto').fill(amount);
  await move.getByLabel('Motivo').selectOption({ label: 'Cambio' });
  await move.getByRole('button', { name: 'Guardar' }).click();
  await expect(move).toBeHidden();
  await expect(page.getByTestId('cash-row')).toHaveCount(1);
}

test.describe('a cashier counts blind (#1666)', () => {
  test('Caja and the drop sheet show no drawer figure; he drops what he counts in 3 taps, and a shortage shows at the close', async ({
    page,
  }) => {
    await openShift(page, '1000');
    await blindCaja(page);
    await cashIn(page, '750');
    await blindCaja(page);

    const { tap, count } = tapper();
    await tap(page.getByRole('button', { name: 'Retiro a caja fuerte' }));
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toContainText('No es un gasto.');
    await expect(sheet).toContainText('Cuenta lo que sacas y elige o escribe esa cantidad.');
    await expect(sheet).not.toContainText('Efectivo en caja ahora');
    // #1669: no "Todo menos fondo" (all but the float, $750.00, would tell the drawer once saved)
    await expect(sheet.getByRole('button', { name: /Todo menos fondo/ })).toHaveCount(0);
    await expect(sheet).not.toContainText('$750.00');
    await expect(sheet).not.toContainText('$1,750.00');
    const chip = sheet.getByRole('button', { name: '$500.00', exact: true });
    await tap(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.getByTestId('safe-drop-over')).toHaveCount(0);
    await tap(sheet.getByRole('button', { name: 'Confirmar' }));
    await expect(sheet).toBeHidden();
    expect(count()).toBe(3);

    // saved: his own drop says what left (he chose it), and Caja still no figure
    const drop = page.getByTestId('cash-row').filter({ hasText: 'Retiro a caja fuerte' });
    await expect(drop).toHaveCount(1);
    await expect(drop).toContainText('$500.00');
    await blindCaja(page);

    // the drawer was $100.00 short: the drop is what reached the safe, so the shortage stays in
    // the drawer and the close shows it (with "Todo menos fondo" it went into the safe unseen)
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(counting).toBeVisible();
    await expect(counting).not.toContainText('Debía haber');
    await expect(counting).not.toContainText('Efectivo en caja ahora');
    await counting.getByLabel('Cuántos $500.00').fill('2');
    await counting.getByLabel('Cuántos $100.00').fill('1');
    await counting.getByLabel('Cuántos $50.00').fill('1');
    await expect(counting.getByTestId('counted-total')).toContainText('$1,150.00');
    await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$1,250.00');
    await expect(page.getByTestId('result-difference')).toHaveText('Falta $100.00');
  });

  test('a manager’s "Todo menos fondo" in his drawer shows him no amount until the count; she sees it (#1669)', async ({
    page,
  }) => {
    await openShift(page, '1000');
    await cashIn(page, '750');
    await lockTablet(page);

    // Marisol, the manager, drops all but the float from Beto's drawer: 3 taps, and she sees it
    await enter(page, 'Marisol', '1111');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByTestId('cash-now')).toContainText('$1,750.00');
    const { tap, count } = tapper();
    await tap(page.getByRole('button', { name: 'Retiro a caja fuerte' }));
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toContainText('Efectivo en caja ahora: $1,750.00');
    const rest = sheet.getByRole('button', { name: /Todo menos fondo/ });
    await expect(rest).toContainText('$750.00');
    await tap(rest);
    await expect(rest).toHaveAttribute('aria-pressed', 'true');
    await tap(sheet.getByRole('button', { name: 'Confirmar' }));
    await expect(sheet).toBeHidden();
    expect(count()).toBe(3);
    await expect(page.getByTestId('cash-now')).toContainText('$1,000.00');
    const drop = page.getByTestId('cash-row').filter({ hasText: 'Retiro a caja fuerte' });
    await expect(drop).toContainText('$750.00');
    await expect(drop.getByRole('button', { name: 'Corregir' })).toBeVisible();
    await lockTablet(page);

    // Beto back: the drop is listed with no amount and no Corregir; nothing else gives it away
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await blindCaja(page);
    const hidden = page.getByTestId('cash-row').filter({ hasText: 'Retiro a caja fuerte' });
    await expect(hidden).toHaveCount(1);
    await expect(hidden).toContainText('El monto se ve en el corte.');
    await expect(hidden).not.toContainText('$750.00');
    await expect(hidden.getByTestId('cash-amount-hidden')).toBeVisible();
    await expect(hidden.getByRole('button', { name: 'Corregir' })).toHaveCount(0);

    // once he has counted it is no secret: the close shows what there should have been
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(counting).toBeVisible();
    await expect(counting).not.toContainText('$750.00');
    await counting.getByLabel('Cuántos $500.00').fill('2');
    await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-expected')).toHaveText('$1,000.00');
    await expect(page.getByTestId('cash-ticket')).toContainText(/Total a caja fuerte\s+\$750\.00/);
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
