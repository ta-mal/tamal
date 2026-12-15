import { expect, type Page } from '@playwright/test';

/**
 * Opens a saved dish from the menu list. The list is the whole shared mock menu (about 90 rows)
 * and other tests add dishes to it, so a reload can put a new dish above ours and slide our row
 * between the click's press and release: the click then does nothing (#865, #884). Search for the
 * dish first and wait for exactly one row, so the click has one place to land. The search is
 * cleared once the form is open, so the test goes on to see the whole list as before.
 *
 * A copy ("<name> (copia)") also matches the search, so it is left out unless the name asked for
 * is the copy's own.
 */
export async function openDish(page: Page, name: string): Promise<void> {
  const search = page.getByLabel('Buscar platillo');
  await search.fill(name);
  const buttons = page.getByRole('list', { name: 'Platillos del menú' }).getByRole('button');
  const rows = name.includes('(copia)') ? buttons : buttons.filter({ hasNotText: '(copia)' });
  // The whole step is retried: the list can still show the last search, or the cleared list of
  // the call before, for a moment (the one row left must be ours, and a slow answer can bring the
  // whole menu back after the count was one), and a reload that replaces the row between press
  // and release drops the click even when it is the only row. A click on a form that is already
  // open does nothing, so trying again is safe.
  await expect(async () => {
    await expect(rows).toHaveCount(1, { timeout: 2000 });
    await expect(rows).toContainText(name, { timeout: 2000 });
    await rows.click({ timeout: 3000 });
    await expect(page.getByRole('button', { name: 'Guardar' })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 30_000 });
  await search.fill('');
}
