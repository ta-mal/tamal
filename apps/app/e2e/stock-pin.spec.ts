import { enter, lockTablet, pairByLink } from './helpers';
import { expect, type Page, test } from './scoped';
import { navigation, openTabletAs, places } from './shell-helpers';

/**
 * The stock screen on a PIN tablet (#185), against the mock API. A PIN session holds no
 * `costing.read`: stock shows without values and movements say who may read them. Marisol is the
 * demo manager (PIN 1111), Chuy the kitchen (4444), Beto the cashier (2222), Ana the waiter.
 * Tests use the scoped `test`: nothing here changes what other tests read.
 */
async function openStock(page: Page, name: string, pin: string): Promise<void> {
  await openTabletAs(page, name, pin);
  await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await page.getByRole('button', { name: 'Existencias', exact: true }).click();
  await expect(page.getByText('Cargando las existencias…')).toHaveCount(0);
  await expect(rowButton(page, 'Aguacate Hass')).toBeVisible();
}

const rowButton = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^${name}`) });
const row = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ has: rowButton(page, name) });

for (const [name, pin] of [
  ['Marisol', '1111'],
  ['Chuy', '4444'],
] as const) {
  test.describe(`stock on a tablet as ${name} (#185)`, () => {
    test('shows what is on hand and what is low, with no values', async ({ page }) => {
      await openStock(page, name, pin);
      const aguacate = row(page, 'Aguacate Hass');
      await expect(aguacate).toContainText('Hay 700 g');
      await expect(aguacate).toContainText('Mínimo 3 kg');
      await expect(aguacate).toContainText('Bajo mínimo');
      await expect(row(page, 'Piña')).toContainText('En negativo');
      await expect(page.getByText('Valor de lo que hay')).toHaveCount(0);
      await expect(aguacate).not.toContainText('Valor');
      await page.getByRole('button', { name: /^Bajo mínimo \(\d+\)$/ }).click();
      await expect(row(page, 'Carne al pastor')).toHaveCount(0);
    });

    test('a row opens the note about movements and asks the server for none', async ({ page }) => {
      const movements: string[] = [];
      page.on('request', (r) => {
        if (r.url().includes('/v1/inventory/movements')) movements.push(r.url());
      });
      await openStock(page, name, pin);
      await rowButton(page, 'Aguacate Hass').click();
      await expect(page.getByText(/^Los movimientos los ve quien tiene acceso/)).toBeVisible();
      expect(movements).toEqual([]);
    });
  });
}

test.describe('who gets the stock screen on a tablet (#185)', () => {
  for (const [name, pin] of [
    ['Beto', '2222'],
    ['Ana', '3333'],
  ] as const) {
    test(`${name} has no Inventario`, async ({ page }) => {
      await pairByLink(page);
      // Registered before the PIN is typed, so the answer cannot be missed (#924): the check
      // below must run after the server said what this session holds, not before.
      const me = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/v1/me' && r.status() === 200,
      );
      await enter(page, name, pin);
      await expect(page.getByRole('heading', { name: `Hola, ${name}` })).toBeVisible();
      await me;
      await expect.poll(() => places(page)).not.toContain('Inventario');
      await expect(page.getByRole('button', { name: 'Existencias', exact: true })).toHaveCount(0);
    });
  }

  test('a tablet a manager un-paired goes back to pairing when the stock screen finds out (#924)', async ({
    page,
  }) => {
    // Nothing else may notice first: the 5-second pull is held back, so only the stock call can.
    await page.route('**/v1/pos/sync/pull**', (route) => route.abort());
    const deviceId = await pairByLink(page);
    // The places come from what the server says this session holds (/v1/me): wait for that
    // answer, not for 5 s of it (#1343), as the Beto and Ana tests above do.
    const me = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/v1/me' && r.status() === 200,
    );
    await enter(page, 'Chuy', '4444');
    await expect(page.getByRole('heading', { name: 'Hola, Chuy' })).toBeVisible();
    await me;
    await expect.poll(() => places(page), { timeout: 15_000 }).toContain('Inventario');
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await page.getByRole('button', { name: 'Existencias', exact: true }).click();
    await expect(rowButton(page, 'Aguacate Hass')).toBeVisible();
    const gone = await page.request.delete(`/v1/devices/${deviceId}`, {
      headers: { Authorization: 'Bearer mock-owner' },
    });
    expect(gone.ok()).toBe(true);
    // Away from the stock and back: the screen asks again, with the revoked device's token. The
    // screen may ask by itself first (then the buttons are gone and the clicks are not needed).
    const quick = { timeout: 3_000 };
    await page
      .getByRole('button', { name: /^Insumos y recetas/ })
      .click(quick)
      .then(() => page.getByRole('button', { name: 'Existencias', exact: true }).click(quick))
      .catch(() => undefined);
    // Not "¿Quién eres?" (a lock): the tablet is no longer paired.
    await expect(
      page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
  });

  test('locking the tablet asks for a PIN again', async ({ page }) => {
    await openTabletAs(page, 'Beto', '2222');
    await lockTablet(page);
  });

  test('the other sections of Inventario and the cost screens stay unbuilt', async ({ page }) => {
    await openTabletAs(page, 'Marisol', '1111');
    await expect.poll(() => places(page)).toContain('Inventario');
    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(page.getByRole('button', { name: 'Existencias', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Insumos y recetas/ })).toBeVisible();
    await page.getByRole('button', { name: /^Insumos y recetas/ }).click();
    await expect(page.getByText('Cargando las existencias…')).toHaveCount(0);
    await expect(page.getByRole('list', { name: /^Existencias de/ })).toHaveCount(0);
  });
});
