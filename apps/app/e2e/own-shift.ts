import { expect, type Page } from '@playwright/test';
import { navigation } from './shell-helpers';

/**
 * TM-2016, TM-2050: a tablet that pushes its sales takes cash into some open drawer of the
 * location, the latest opened unless it has its own (#1511), and the mock is shared: another
 * test's open drawer (pedido-de-app's) would count this test's cash. So a test whose tablet
 * pushes a cash sale opens a drawer of its own first and closes it at the end.
 */

/** Opens a drawer of this tablet's own (float $50.00) and goes back to the tables. */
export async function openOwnShift(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('50');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
}

/**
 * Closes the drawer `openOwnShift` opened, so no open drawer is left on the shared mock. `counted`
 * is what the cashier counts, by note or coin ("$100.00": "1"), and `expected` is what the corte
 * says the drawer should hold: the $50.00 float plus the cash this test took, less its change.
 */
export async function closeOwnShift(
  page: Page,
  counted: Record<string, string>,
  expected: string,
): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  // The shared mock holds other tests' open tables, and the drawer's close warns about them (its
  // tables are not this test's): the warning is answered, the count is what this test is after.
  const anyway = page.getByRole('button', { name: 'Cerrar de todos modos' });
  // The suite's own handler (`acceptOpenTablesAsk`) may press it first: then there is nothing left
  // to press, and a plain click would wait for the button until the test runs out of time.
  await expect(async () => {
    if (await anyway.isVisible()) await anyway.click({ timeout: 1_000 });
    await expect(count).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  for (const [note, how] of Object.entries(counted)) {
    await count.getByLabel(`Cuántos ${note}`).fill(how);
  }
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-expected')).toHaveText(expected);
  // The close is on the server only when the recount button comes on (#1019): a page that ends
  // before that leaves the drawer open on the shared mock.
  await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
    timeout: 40_000,
  });
}
