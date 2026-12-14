import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * The stock screen (#185), against the mock API. The demo place has "Aguacate Hass" below its
 * minimum (700 g on hand, minimum 3 kg) and "Piña" below zero (-505.4 g, four movements that add
 * up to it). The screen only reads, so these tests change nothing on the shared mock.
 */

async function openStock(page: Page, who: 'gerente' | 'dueño' = 'dueño'): Promise<void> {
  await signInDemo(page, who);
  await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await page.getByRole('button', { name: 'Existencias', exact: true }).click();
  await expect(page.getByText('Cargando las existencias…')).toHaveCount(0);
  await expect(rowButton(page, 'Aguacate Hass')).toBeVisible();
}

/** The button of an ingredient's row: its name comes first in the row's words. */
const rowButton = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}`) });
const row = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ has: rowButton(page, name) });

test.describe('stock (#185)', () => {
  test('lists what is on hand by storage area, with the minimum and what is low', async ({
    page,
  }) => {
    await openStock(page);
    for (const area of ['Refrigerador de cocina', 'Barra', 'Bodega']) {
      await expect(page.getByRole('heading', { name: area, level: 3 })).toBeVisible();
    }
    const aguacate = row(page, 'Aguacate Hass');
    await expect(aguacate).toContainText('Hay 700 g');
    await expect(aguacate).toContainText('Mínimo 3 kg');
    await expect(aguacate).toContainText('Bajo mínimo');
    const pastor = row(page, 'Carne al pastor');
    await expect(pastor).toContainText('Hay 11.75 kg');
    await expect(pastor).not.toContainText('Bajo mínimo');
    // The owner sees costs: the value of the shelf and of each row.
    await expect(page.getByText('Valor de lo que hay')).toBeVisible();
    await expect(aguacate).toContainText('Valor $62.30');
  });

  test('"Bajo mínimo" keeps only what has to be reordered, negative stock included', async ({
    page,
  }) => {
    await openStock(page);
    await page.getByRole('button', { name: /^Bajo mínimo \(\d+\)$/ }).click();
    await expect(row(page, 'Aguacate Hass')).toBeVisible();
    await expect(row(page, 'Piña')).toBeVisible();
    await expect(row(page, 'Carne al pastor')).toHaveCount(0);
    await page.getByRole('button', { name: /^Todo \(\d+\)$/ }).click();
    await expect(row(page, 'Carne al pastor')).toBeVisible();
  });

  test('negative stock is marked and says what it usually means', async ({ page }) => {
    await openStock(page);
    const pina = row(page, 'Piña');
    await expect(pina).toContainText('Hay -505.4 g');
    await expect(pina).toContainText('En negativo');
    await expect(pina).toContainText('Casi siempre es una compra que no se capturó');
    await expect(row(page, 'Carne al pastor')).not.toContainText('Casi siempre');
  });

  test('tapping an ingredient explains its number with its movements', async ({ page }) => {
    await openStock(page);
    await rowButton(page, 'Piña').click();
    const moves = page.getByRole('region', { name: 'Movimientos de Piña' });
    await expect(moves.getByRole('table')).toBeVisible();
    // A header row and the four movements of the demo.
    await expect(moves.getByRole('row')).toHaveCount(5);
    await expect(moves).toContainText('Todos suman -505.4 g.');
    // Closing returns to the list.
    await moves.getByRole('button', { name: 'Cerrar' }).click();
    await expect(moves).toHaveCount(0);
    await expect(rowButton(page, 'Piña')).toBeFocused();
  });

  test('has no accessibility violations, list and movements open', async ({ page }) => {
    await openStock(page);
    await rowButton(page, 'Piña').click();
    await expect(page.getByRole('region', { name: 'Movimientos de Piña' })).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });
});
