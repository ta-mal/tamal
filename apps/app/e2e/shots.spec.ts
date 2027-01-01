import { expect, type Page, test } from './base';
import { DEMO, enter, pairByLink, typePin } from './helpers';
import { openPlace } from './shell-helpers';

/**
 * Screenshots of every screen and state, for design review (`TAMAL_SHOTS=<folder>`). Not part of
 * the normal run.
 */
const OUT = process.env.TAMAL_SHOTS;
test.skip(OUT === undefined, 'Set TAMAL_SHOTS to a folder to take screenshots');
test.skip(({ browserName }) => browserName !== 'chromium', 'One browser is enough for pictures');

const SIZES = [
  { name: 'tablet', width: 1180, height: 820 },
  { name: 'portrait', width: 820, height: 1180 },
  { name: 'phone', width: 390, height: 844 },
];

async function shot(page: Page, size: string, name: string) {
  await page.screenshot({ path: `${OUT ?? ''}/${size}-${name}.png`, fullPage: true });
}

for (const size of SIZES) {
  test(`tablet screens at ${size.name}`, async ({ page, request }) => {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Escanear el QR' })).toBeVisible();
    await shot(page, size.name, '01-welcome');

    await page.goto(`/p#${DEMO.pairs}`);
    await expect(page.getByText('Taquería El Güero, Centro')).toBeVisible();
    await shot(page, size.name, '02-confirm');

    await page.goto(`/p#${DEMO.used}`);
    await expect(page.getByRole('alert')).toBeVisible();
    await shot(page, size.name, '03-used-code');

    const deviceId = await pairByLink(page);
    await shot(page, size.name, '04-lock');
    await enter(page, 'Ana', '0000', { lands: false });
    await expect(page.getByText(/PIN incorrecto/)).toBeVisible();
    await shot(page, size.name, '05-wrong-pin');
    for (let i = 0; i < 4; i += 1) await typePin(page, '0000');
    await expect(page.getByText(/Demasiados intentos/)).toBeVisible();
    await shot(page, size.name, '06-wait');

    await enter(page, 'Marisol', '11', { lands: false });
    await shot(page, size.name, '07-typing');
    await typePin(page, '11');
    await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
    await shot(page, size.name, '08-home');

    await request.delete(`/v1/devices/${deviceId}`, {
      headers: { Authorization: 'Bearer mock-manager' },
    });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Vincular de nuevo' })).toBeVisible();
    await shot(page, size.name, '09-unpaired');
  });

  test(`manager screens at ${size.name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/gerente');
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible();
    await shot(page, size.name, '20-signin');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await shot(page, size.name, '21-name-missing');
    await page.getByLabel('Nombre de la tablet').fill('Caja 2');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByText(/Vence en/)).toBeVisible();
    await shot(page, size.name, '22-qr');

    await page.route('**/v1/devices/pairing-codes', (route) =>
      route.fulfill({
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
      }),
    );
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await page.getByLabel('Nombre de la tablet').fill('Caja 3');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(
      page.getByRole('heading', { name: 'Faltan los ajustes del restaurante' }),
    ).toBeVisible();
    await shot(page, size.name, '23-settings-not-saved');
  });
}
