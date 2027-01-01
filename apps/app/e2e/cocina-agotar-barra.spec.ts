import { expect, test } from './base';
import { enter, pairByLink } from './helpers';
import { OWNER, unique } from './r6-helpers';

/**
 * TM-2191 (proposed, recommended default, waiter loop r139): "Agotar" opens on the first category
 * with a dish for the station on screen. Chuy on a phone taps Barra, then Agotar: the sheet is on
 * Bebidas, and a drink is sold out in 3 taps (Agotar, the drink, "Agotar 1 platillo"). The drink
 * is this test's own, put back and deleted at the end.
 */

const made: string[] = [];

test.describe('Agotar opens on the station on screen (TM-2191)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER }).catch(() => undefined);
    }
  });

  test('from Barra, Agotar opens on Bebidas and a drink goes out in 3 taps', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const stations = await page.request.get('/v1/stations', { headers: OWNER });
    const bar = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
      (s) => s.name === 'Barra',
    );
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const drinks = (
      (await categories.json()) as { items: { id: string; name: string }[] }
    ).items.find((c) => c.name === 'Bebidas');
    if (bar === undefined || drinks === undefined) throw new Error('The demo has no Barra.');
    const name = unique('Cerveza');
    const created = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: drinks.id, price: 4000, station_id: bar.id },
    });
    expect(created.ok()).toBe(true);
    const id = ((await created.json()) as { id: string }).id;
    made.push(id);

    await pairByLink(page);
    await enter(page, 'Chuy', '4444');
    await expect(page.getByTestId('cocina')).toBeVisible();
    await page
      .locator('.cocina-stations')
      .getByRole('button', { name: 'Barra', exact: true })
      .click();
    await expect(
      page.locator('.cocina-stations').getByRole('button', { name: 'Barra', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');

    let taps = 0;
    await page.getByTestId('cocina-agotar-chip').click();
    taps += 1;
    const pick = page.getByTestId('cocina-agotar-sheet');
    await expect(
      pick.getByRole('group', { name: 'Categorías' }).getByRole('button', { name: 'Bebidas' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await pick.getByRole('button', { name: `Agotar ${name}` }).click();
    taps += 1;
    await page.getByTestId('cocina-agotar-confirm').click();
    taps += 1;
    expect(taps).toBe(3);
    await expect(page.getByTestId('cocina-sold-out-done')).toContainText(`${name} quedó agotado.`);
    await expect
      .poll(async () => {
        const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
        return ((await answer.json()) as { is_available: boolean }).is_available;
      })
      .toBe(false);
  });
});
