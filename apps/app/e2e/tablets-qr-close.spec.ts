import { expect, type Page, test } from './scoped';
import { openPlace } from './shell-helpers';

/** Makes a QR for `name` on the manager's page, and a second page pairs with it. */
async function pairNamed(page: Page, name: string): Promise<void> {
  await page.getByLabel('Nombre de la tablet').fill(name);
  const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
  await page.getByRole('button', { name: 'Crear QR' }).click();
  const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
  const tablet = await page.context().newPage();
  await tablet.goto(new URL(qrText).pathname + new URL(qrText).hash);
  await tablet.getByRole('button', { name: 'Vincular', exact: true }).click();
  await expect(tablet.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
}

const unique = (what: string) => `${what} ${Math.random().toString(36).slice(2, 6)}`;

test.describe('the spent QR closes (#678)', () => {
  test('when its tablet is in the list, even if no earlier look ever loaded', async ({ page }) => {
    // Every look at the list fails until the tablet has paired: the first one that loads already
    // holds it, so it is not "new since the last look". The QR still closes: its id is there.
    let failing = true;
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) => {
        if (!failing || route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'internal', message: 'down', message_es: 'No se pudo cargar.' },
          }),
        });
      },
    );
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    await expect(page.getByText('No se pudo cargar.')).toBeVisible();

    const name = unique('Barra');
    await pairNamed(page, name);
    await expect(page.getByRole('img', { name: /Escanea este QR/ })).toBeVisible();
    failing = false;

    // The list looks again every few seconds while the QR is on screen.
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('img', { name: /Escanea este QR/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    // The QR does not just vanish: the list says why, and marks the tablet.
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible();
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
  });
});
