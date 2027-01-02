import { expect } from '@playwright/test';
import { enter, pairByLink, typePin } from './helpers';
import { navigation, openPlace } from './shell-helpers';
import { test } from './scoped';

/**
 * TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): Marisol is the only
 * manager with a PIN at her location. She closes her drawer short, taps "Volver a contar el
 * cajón", and the sheet says at the top, before any row, that her own PIN saves it; the corte then
 * reads "Recontado sin segundo gerente · Marisol" and Alertas lists it for the owner. The test's
 * own scope gives it its own staff (nobody else adds a manager to it) and its own tablet and shift.
 */
test('the only manager recounts her own drawer with her own PIN; the corte and Alertas say so', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('1300');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await count.getByLabel('Cuántos $500.00').fill('1');
  await count.getByLabel('Cuántos $200.00').fill('1');
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-difference')).toHaveText('Falta $600.00');
  const again = page.getByRole('button', { name: 'Volver a contar el cajón' });
  await expect(again).toBeEnabled({ timeout: 40_000 }); // the server holds the close (#1019)
  await expect(page.getByTestId('recount-nobody')).toHaveCount(0);

  let taps = 0;
  await again.click();
  taps += 1;
  const sheet = page.getByRole('dialog', { name: 'Contar el cajón otra vez' });
  const note = sheet.getByTestId('recount-pin-note');
  await expect(note).toHaveText(
    'Ya viste lo que debía haber. No hay otro gerente con PIN aquí: guarda el nuevo conteo con tu propio PIN. El corte dirá "Recontado sin segundo gerente" y el dueño lo verá en Alertas.',
  );
  // the notice is at the top: above the first denomination row, seen before counting
  const noteBox = await note.boundingBox();
  const firstRow = await sheet.getByLabel('Cuántos $1,000.00').boundingBox();
  expect(noteBox !== null && firstRow !== null && noteBox.y < firstRow.y).toBe(true);
  await sheet.getByLabel('Cuántos $500.00').fill('2');
  taps += 1;
  await sheet.getByLabel('Cuántos $200.00').fill('1');
  taps += 1;
  await sheet.getByLabel('Cuántos $100.00').fill('1');
  taps += 1;
  await sheet.getByLabel('Por qué lo cuentas otra vez').fill('Faltó un billete de $500');
  taps += 1;
  await sheet.getByRole('radio', { name: 'Marisol' }).click();
  taps += 1;
  await typePin(page, '1111');
  taps += 4;
  await expect(page.getByTestId('result-counted')).toHaveText('$1,300.00');
  await expect(page.getByText('Cuadra', { exact: true })).toBeVisible();
  // open, three rows counted, why, who, four digits
  expect(taps).toBe(10);

  const ticket = page.getByTestId('cash-ticket');
  await expect(ticket).toContainText('Primer conteo');
  await expect(ticket).toContainText('Recontado sin segundo gerente · Marisol');
  await expect(ticket).not.toContainText('Autorizó Marisol');

  // Alertas lists it for the owner, once the server holds the recount
  await page.getByRole('button', { name: 'Listo' }).click();
  await openPlace(page, 'Alertas');
  const alone = page.getByTestId('alert-recount-alone');
  await expect(async () => {
    // Alertas reads the server's closed shifts when it opens: away and back asks again
    await openPlace(page, 'Caja');
    await openPlace(page, 'Alertas');
    await expect(
      alone.getByRole('listitem').filter({
        hasText:
          /Recontado sin segundo gerente · Marisol.*Primer conteo \$700\.00 · Nuevo conteo \$1,300\.00/s,
      }),
    ).not.toHaveCount(0, { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
});
