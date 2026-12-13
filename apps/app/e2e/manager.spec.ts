import { expect, test } from '@playwright/test';

test.describe("the manager's QR (contract 5.8)", () => {
  test('a QR the manager makes pairs a new tablet to that place', async ({ page, browser }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByText('Escribe un nombre para la tablet.')).toBeVisible();

    // The mock is shared by every browser's run, and a name already paired in a place is refused.
    const name = `Caja ${Math.random().toString(36).slice(2, 6)}`;
    await page.getByLabel('Nombre de la tablet').fill(name);
    const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
    await page.getByRole('button', { name: 'Crear QR' }).click();
    const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
    await expect(page.getByText(`Escanea este QR con la tablet “${name}”.`)).toBeVisible();
    await expect(page.getByRole('timer')).toHaveText(/^Vence en [45]:\d\d min$/);

    // The tablet opens the QR's link: same path, on this server.
    const tablet = await browser.newPage();
    await tablet.goto(new URL(qrText).pathname + new URL(qrText).hash);
    await expect(tablet.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible();
    await tablet.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(tablet.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await tablet.close();
  });

  test('leaving the manager’s side on a tablet signs the manager out', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Entrar como gerente' }).click();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Escanear el QR' })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
  });

  test('signing out leaves nobody named in the bar', async ({ page }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    const bar = page.locator('.shell-context');
    await expect(bar).toBeVisible();
    await page.getByRole('button', { name: 'Salir' }).click();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
    await expect(bar).toHaveCount(0);
  });

  test('settings not saved: says so, and the manager can try again', async ({ page }) => {
    let refused = false;
    await page.route('**/v1/devices/pairing-codes', async (route) => {
      if (refused) return route.continue();
      refused = true;
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'settings_not_saved',
            message: 'Save the settings first.',
            message_es:
              'Antes de vincular una tablet, guarda los ajustes del restaurante (IVA, motivos y propinas).',
          },
        }),
      });
    });
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await page.getByLabel('Nombre de la tablet').fill('Caja 3');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(
      page.getByRole('heading', { name: 'Faltan los ajustes del restaurante' }),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(/guarda los ajustes del restaurante/);
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByText('Escanea este QR con la tablet “Caja 3”.')).toBeVisible();
  });
});
