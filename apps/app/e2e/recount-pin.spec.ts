import { expect, type Page } from '@playwright/test';
import { test } from './base';
import { enter, lockTablet, pairByLink, typePin } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #175 (proposed, recommended default "recontar-pin"; design 08 section 6.2): the person who
 * closed a shift saw "Debía haber" and the difference, so changing their count takes another
 * manager's PIN; the corte prints the first count next to the new one, with who allowed it and
 * when. A manager counting another person's shift needs none. Each test pairs a tablet of its
 * own and opens a shift of its own on it (the mock is shared and never reset).
 */

/** Opens a $1,000.00 shift as `who`, counts $500.00 and waits until the server holds the close. */
async function closeShort(page: Page, who: string, pin: string): Promise<void> {
  await pairByLink(page);
  await enter(page, who, pin);
  await expect(page.getByRole('heading', { name: `Hola, ${who}` })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('1000');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $500.00').fill('1');
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-difference')).toHaveText('Falta $500.00');
  // the recount waits for the server to hold the close (#1019)
  await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
    timeout: 40_000,
  });
  await expect(page.getByTestId('recount-blocked')).toBeHidden();
}

test.describe('a recount after the result needs a manager PIN (#175)', () => {
  test('the cashier recounts with Marisol’s PIN; a wrong PIN saves nothing; the corte keeps the first count', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await closeShort(page, 'Beto', '2222');

    let taps = 0;
    await page.getByRole('button', { name: 'Volver a contar el cajón' }).click();
    taps += 1;
    const again = page.getByRole('dialog', { name: 'Contar el cajón otra vez' });
    await expect(again.getByTestId('recount-pin-note')).toHaveText(
      'Ya viste lo que debía haber. Para cambiar tu conteo, otro gerente lo autoriza con su PIN. El primer conteo queda en el corte.',
    );
    // no button saves it: the manager's last digit does
    await expect(again.getByRole('button', { name: 'Guardar el nuevo conteo' })).toHaveCount(0);
    await again.getByLabel('Cuántos $500.00').fill('2');
    taps += 1;
    await again.getByLabel('Por qué lo cuentas otra vez').fill('Faltó un billete de $500');
    taps += 1;
    await again.getByRole('radio', { name: 'Marisol' }).click();
    taps += 1;
    await typePin(page, '9999');
    await expect(again).toContainText('PIN incorrecto');
    // nothing changed: the corte still shows the first count
    await expect(page.getByTestId('result-counted')).toHaveText('$500.00');
    await typePin(page, '1111');
    taps += 4;
    await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
    await expect(page.getByText('Cuadra', { exact: true })).toBeVisible();
    // open, count, why, who, four digits: as few as a recount with a PIN allows
    expect(taps).toBe(8);

    const ticket = page.getByTestId('cash-ticket');
    await expect(ticket).toContainText('CONTEOS DEL CAJÓN');
    await expect(ticket).toContainText('Primer conteo');
    await expect(ticket).toContainText('Nuevo conteo');
    await expect(ticket).toContainText('Autorizó Marisol');
    await expect(ticket).toContainText('Por qué: Faltó un billete de $500');
  });

  test('a manager counting the cashier’s shift needs no PIN', async ({ page }) => {
    test.setTimeout(90_000);
    await closeShort(page, 'Beto', '2222');
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
    await lockTablet(page);

    // "Hoy trabajan" is a read of its own that lands above the recount button, on a loaded
    // runner after the button is drawn (TM-1860): hold it back so every run meets that order.
    await page.route('**/v1/locations/*/staff-today', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.continue();
    });
    await enter(page, 'Marisol', '1111');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    // the settled screen: the row above the button is drawn, so the button stops moving
    await expect(page.getByTestId('cash-staff-today')).toBeVisible();
    await page.getByRole('button', { name: 'Volver a contar el último turno cerrado' }).click();
    await expect(page.getByTestId('result-counted')).toHaveText('$500.00');
    await page.getByRole('button', { name: 'Volver a contar el cajón' }).click();
    const again = page.getByRole('dialog', { name: 'Contar el cajón otra vez' });
    await expect(again.getByTestId('recount-pin-note')).toHaveCount(0);
    await again.getByLabel('Cuántos $500.00').fill('2');
    await again.getByLabel('Por qué lo cuentas otra vez').fill('Revisión del cajón');
    await again.getByRole('button', { name: 'Guardar el nuevo conteo' }).click();
    await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
  });

  test('a manager who closed her own shift needs another manager; with none here her count stays', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await closeShort(page, 'Marisol', '1111');
    await page.getByRole('button', { name: 'Volver a contar el cajón' }).click();
    const again = page.getByRole('dialog', { name: 'Contar el cajón otra vez' });
    await expect(again.getByTestId('cash-no-approvers')).toHaveText(
      'Ningún otro gerente con PIN puede autorizarlo desde esta tablet. Tu primer conteo queda guardado; pide a un gerente que revise el turno.',
    );
    await expect(again.getByRole('button', { name: 'Guardar el nuevo conteo' })).toHaveCount(0);
  });
});
