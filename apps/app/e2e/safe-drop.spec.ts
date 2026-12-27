import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1656 (proposed, recommended default "retiro-fuerte", waiter loop r19): a cash drop to the
 * safe. Caja always shows "Efectivo en caja ahora", the very sum the close counts against
 * ("Debía haber"); "Retiro a caja fuerte" takes 3 taps (the button, an amount chip, Confirmar),
 * with no reason to pick; the corte prints the drops in their own section. A drop of more than
 * the drawer holds is said in words and still saved. Each test pairs a tablet of its own, which
 * keeps what it writes (`keepSalesOnTablet`), so the shared mock is untouched.
 *
 * #1666 (proposed, "conteo-ciego"): the figures are for someone who may reopen, so here Marisol,
 * the manager (PIN 1111), runs the drawer; a cashier's blind Caja is `blind-count.spec.ts`.
 */

async function openShift(page: Page, float: string): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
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

test.describe('a cash drop to the safe (#1656)', () => {
  test('takes 3 taps, lowers the cash now and Debía haber alike, and prints apart on the corte', async ({
    page,
  }) => {
    await openShift(page, '1000');
    const now = page.getByTestId('cash-now');
    await expect(now).toContainText('Efectivo en caja ahora');
    await expect(now).toContainText('$1,000.00');

    const { tap, count } = tapper();
    await tap(page.getByRole('button', { name: 'Retiro a caja fuerte' }));
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toContainText('Efectivo en caja ahora: $1,000.00');
    await expect(sheet).toContainText('No es un gasto.');
    // all but the float of $1,000.00 is nothing: no such chip
    await expect(sheet.getByRole('button', { name: /Todo menos fondo/ })).toHaveCount(0);
    const chip = sheet.getByRole('button', { name: '$500.00', exact: true });
    await tap(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await tap(sheet.getByRole('button', { name: 'Confirmar' }));
    await expect(sheet).toBeHidden();
    expect(count()).toBe(3);

    await expect(now).toContainText('$500.00');
    const row = page.getByTestId('cash-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Retiro a caja fuerte');
    await expect(row).toContainText('$500.00');

    // the count is blind: the figure is out of view while counting
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(counting).toBeVisible();
    await expect(now).toBeHidden();
    await counting.getByLabel('Cuántos $500.00').fill('1');
    await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    // Debía haber is the figure Caja showed
    await expect(page.getByTestId('result-expected')).toHaveText('$500.00');
    const ticket = page.getByTestId('cash-ticket');
    await expect(ticket).toContainText('RETIROS A CAJA FUERTE');
    await expect(ticket).toContainText(/Total a caja fuerte\s+\$500\.00/);
  });

  test('a drop of more than the drawer holds is said in words and still saved', async ({
    page,
  }) => {
    await openShift(page, '800');
    const now = page.getByTestId('cash-now');
    await expect(now).toContainText('$800.00');
    await page.getByRole('button', { name: 'Retiro a caja fuerte' }).click();
    const sheet = page.getByRole('dialog', { name: 'Retiro a caja fuerte' });
    await expect(sheet).toBeVisible();
    await sheet.getByLabel('Otro monto').fill('1000');
    await expect(sheet.getByTestId('safe-drop-over')).toHaveText(
      'Es más de lo que hay en caja ($800.00). Se guarda y queda marcado en el corte.',
    );
    await sheet.getByRole('button', { name: 'Confirmar' }).click();
    await expect(sheet).toBeHidden();
    await expect(now).toContainText('-$200.00');
    await expect(page.getByTestId('cash-row')).toContainText('$1,000.00');
  });
});
