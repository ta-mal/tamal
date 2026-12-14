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

  test('"Todos suman" adds the movements shown, not the number on the row', async ({ page }) => {
    await page.route('**/v1/inventory/movements**', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              location_id: '705e8e51-376b-5785-adbb-405eff4e2a22',
              ingredient_id: '67e4cdcb-88ac-57a5-b3c1-b9ad3061e2b3',
              kind: 'waste',
              qty_delta: '-100',
              occurred_at: '2026-12-14T10:00:00Z',
              business_date: '2026-12-14',
              source: 'waste',
              source_id: '00000000-0000-4000-8000-000000000002',
              unit_cost: null,
              value: null,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await openStock(page);
    await expect(row(page, 'Piña')).toContainText('Hay -505.4 g');
    await rowButton(page, 'Piña').click();
    const moves = page.getByRole('region', { name: 'Movimientos de Piña' });
    await expect(moves).toContainText('Merma');
    await expect(moves).toContainText('Todos suman -100 g.');
  });

  test('another place never shows under this place while its own stock loads', async ({ page }) => {
    const north = '11111111-1111-4111-8111-111111111111';
    // The owner picks from every location the API lists: add a second one.
    await page.route('**/v1/locations**', async (route) => {
      const answer = await route.fetch();
      const list = (await answer.json()) as { items: { id: string; name: string }[] };
      list.items = [...list.items, { id: north, name: 'Norte' }];
      await route.fulfill({ response: answer, json: list });
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/v1/inventory/stock**', async (route) => {
      if (new URL(route.request().url()).searchParams.get('location_id') !== north) {
        await route.continue();
        return;
      }
      await gate;
      await route.fulfill({
        json: {
          items: [
            {
              ingredient_id: '22222222-2222-4222-8222-222222222222',
              name: 'Chile de Norte',
              base_unit: 'g',
              on_hand: '500',
              status: 'no_level',
              storage_area_id: null,
            },
          ],
          next_cursor: null,
        },
      });
    });
    await openStock(page);
    await page.getByLabel('Sucursal').selectOption({ label: 'Norte' });
    // Norte's answer is held back: Centro's rows must be gone, not shown under Norte.
    await expect(page.getByText('Cargando las existencias…')).toBeVisible();
    await expect(rowButton(page, 'Aguacate Hass')).toHaveCount(0);
    await expect(page.getByText('Valor de lo que hay')).toHaveCount(0);
    release();
    await expect(rowButton(page, 'Chile de Norte')).toBeVisible();
    await expect(rowButton(page, 'Aguacate Hass')).toHaveCount(0);
  });

  test('has no accessibility violations, list and movements open', async ({ page }) => {
    await openStock(page);
    await rowButton(page, 'Piña').click();
    await expect(page.getByRole('region', { name: 'Movimientos de Piña' })).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });
});
