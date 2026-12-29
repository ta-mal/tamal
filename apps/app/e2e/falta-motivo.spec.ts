import { randomUUID } from 'node:crypto';
import { expect, keepCloseReason, test } from './base';
import { enter, keepSalesOnTablet, lockTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1998 (proposed, recommended default "falta-motivo"; waiter loop r100; design 08 section 6.2):
 * Beto (the cashier, PIN 2222) counts his drawer $50.00 short. Before the close the sheet shows
 * Debía haber · Contaste · Falta and asks why; he taps "Cambio mal dado", adds a note and closes.
 * Marisol (manager, PIN 1111) then reads "Caja de Beto · falta $50.00 · Cambio mal dado" in
 * Alertas and under "Diferencias de caja" in Ventas de hoy. The close reaches the shared mock (a
 * closed shift is never undone), so the note carries a tag of this test's own: other tests'
 * cortes say "Caja de Beto" too.
 */
test('a $50.00 short corte asks why, and the manager reads the reason in Alertas and Ventas de hoy', async ({
  page,
}) => {
  await keepCloseReason(page);
  const tag = `r100-${randomUUID().slice(0, 8)}`;
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill('1100');
  await page.getByRole('button', { name: 'Abrir turno' }).click();

  // the count: $1,000.00 + $50.00 where the drawer holds its float of $1,100.00
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
  await expect(counting).toBeVisible();
  await expect(counting).not.toContainText('Debía haber');
  await counting.getByLabel('Cuántos $1,000.00').fill('1');
  await counting.getByLabel('Cuántos $50.00').fill('1');
  await expect(counting.getByTestId('counted-total')).toContainText('$1,050.00');
  await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

  // not closed yet: the figures, and why
  const why = page.getByRole('dialog', { name: 'Diferencia en el cajón' });
  await expect(why.getByTestId('reason-expected')).toHaveText('$1,100.00');
  await expect(why.getByTestId('reason-counted')).toHaveText('$1,050.00');
  await expect(why.getByTestId('reason-difference')).toHaveText('Falta $50.00');
  await expect(why).toContainText('¿Por qué hay diferencia?');
  await expect(why.getByRole('textbox')).toHaveCount(1); // the note; the count is locked
  const close = why.getByRole('button', { name: 'Cerrar turno', exact: true });
  await expect(close).toBeEnabled(); // $50.00 is under $100.00: a reason is not required
  await why.getByRole('button', { name: 'Cambio mal dado', exact: true }).click();
  await why.getByRole('textbox').fill(tag);
  const pushed = page.waitForResponse(
    (r) => r.url().endsWith('/v1/pos/sync/push') && r.request().method() === 'POST' && r.ok(),
  );
  await close.click();
  await expect(why).toBeHidden();
  await expect(page.getByTestId('result-difference')).toHaveText('Falta $50.00');
  await pushed;

  // the manager, on the same tablet
  await page.getByRole('button', { name: 'Listo' }).click();
  await lockTablet(page);
  await enter(page, 'Marisol', '1111');
  const reason = `Cambio mal dado · ${tag}`;
  await navigation(page).getByRole('button', { name: 'Alertas' }).click();
  const row = page
    .getByRole('list', { name: 'Alertas pendientes' })
    .getByRole('listitem')
    .filter({ hasText: tag });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Caja de Beto');
  await expect(row).toContainText(`falta $50.00 · ${reason}`);

  await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
  const day = page.getByTestId('today-cash-row').filter({ hasText: tag });
  await expect(day).toHaveText(`Caja de Beto · Falta $50.00 · ${reason}`);
});

/**
 * The blind count stays blind (security review): once "Debía haber" showed, leaving the step and
 * reloading the app comes back to the same count and its reason, never to a fresh count he could
 * make match. This tablet keeps what it writes (`keepSalesOnTablet`): nothing reaches the mock.
 */
test('after "Debía haber" showed, a reload comes back to the locked count, never to a new one', async ({
  page,
}) => {
  await keepCloseReason(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('1100');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
  await counting.getByLabel('Cuántos $1,000.00').fill('1');
  await counting.getByLabel('Cuántos $50.00').fill('1');
  await expect(counting.getByTestId('counted-total')).toContainText('$1,050.00');
  await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  const why = page.getByRole('dialog', { name: 'Diferencia en el cajón' });
  await expect(why.getByTestId('reason-expected')).toHaveText('$1,100.00');

  await page.reload();
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  await expect(why.getByTestId('reason-counted')).toHaveText('$1,050.00');
  await expect(why.getByTestId('reason-difference')).toHaveText('Falta $50.00');
  await expect(counting).toHaveCount(0);
});
