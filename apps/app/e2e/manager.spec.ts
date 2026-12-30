import { expect, test } from './base';
import { openPlace } from './shell-helpers';

test.describe("the manager's QR (contract 5.8)", () => {
  test('a QR the manager makes pairs a new tablet to that place', async ({ page, browser }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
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
    await openPlace(page, 'Dispositivos');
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
    await openPlace(page, 'Dispositivos');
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
    await openPlace(page, 'Dispositivos');
    await page.getByLabel('Nombre de la tablet').fill('Caja 3');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(
      page.getByRole('heading', { name: 'Faltan los ajustes del restaurante' }),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(/guarda los ajustes del restaurante/);
    // A manager may not save settings: no way out to a screen that would refuse them.
    await expect(page.getByRole('button', { name: 'Ir a ajustes' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByText('Escanea este QR con la tablet “Caja 3”.')).toBeVisible();
  });

  test('settings changed by someone else: the screen reads them again and saves next time', async ({
    page,
  }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como dueño' }).click();
    await openPlace(page, 'Dispositivos');
    await page.route('**/v1/devices/pairing-codes', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'settings_not_saved', message: 'x', message_es: 'Guarda los ajustes.' },
        }),
      }),
    );
    await page.getByLabel('Nombre de la tablet').fill('Caja 9');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await page.getByRole('button', { name: 'Ir a ajustes' }).click();
    await expect(page.getByLabel('Propinas sugeridas (%)')).toBeVisible();

    let conflicts = 1;
    await page.route('**/v1/settings', async (route) => {
      if (route.request().method() === 'PATCH' && conflicts-- > 0) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'version_conflict',
              message: 'x',
              message_es: 'Los ajustes cambiaron desde que los viste. Revísalos otra vez.',
            },
          }),
        });
      }
      // The mock's settings are shared by every test running at once: this one saves nothing.
      if (route.request().method() === 'PATCH') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return route.continue();
    });
    const reread = page.waitForResponse(
      (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'GET',
    );
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await reread;
    await expect(page.getByText(/Los ajustes cambiaron desde que los viste/)).toBeVisible();
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
  });

  test('settings not saved: the owner goes to the settings, saves and makes the QR', async ({
    page,
  }, testInfo) => {
    // The first QR asked for is refused as a restaurant with no saved settings is; after the
    // settings PATCH the mock answers as usual.
    let saved = false;
    await page.route('**/v1/devices/pairing-codes', async (route) => {
      if (saved) return route.continue();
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
    await page.getByRole('button', { name: 'Probar como dueño' }).click();
    await openPlace(page, 'Dispositivos');
    await page.getByLabel('Nombre de la tablet').fill('Caja 7');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByRole('button', { name: 'Ir a ajustes' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('1-pairing-settings-missing.png') });
    await page.getByRole('button', { name: 'Ir a ajustes' }).click();
    await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeFocused();

    // A bad tip list is refused on the screen, before any request.
    await page.getByLabel('Propinas sugeridas (%)').fill('150');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText(/Escribe de 1 a 10 porcentajes/)).toBeVisible();
    await page.getByLabel('Propinas sugeridas (%)').fill('10, 15, 20');
    await page.screenshot({ path: testInfo.outputPath('2-settings.png'), fullPage: true });

    // The mock's settings are shared by every test running at once: this one saves nothing, and
    // checks what the screen would have sent.
    let sent: Record<string, unknown> = {};
    await page.route('**/v1/settings', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      sent = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();
    expect(sent).toMatchObject({
      default_tax_rate: '0.16',
      tip_presets_pct: ['10', '15', '20'],
    });
    expect(Object.keys(sent)).toEqual(
      expect.arrayContaining([
        'void_reasons',
        'discount_reasons',
        'cash_movement_reasons',
        'waste_reasons',
        'version',
      ]),
    );
    saved = true;
    await expect(page.getByText('Ajustes guardados. Ya puedes crear el QR.')).toBeVisible();

    await page.getByLabel('Nombre de la tablet').fill('Caja 7');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(page.getByText('Escanea este QR con la tablet “Caja 7”.')).toBeVisible();
  });

  test('the settings screen can be left without saving', async ({ page }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como dueño' }).click();
    await openPlace(page, 'Dispositivos');
    await page.route('**/v1/devices/pairing-codes', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'settings_not_saved', message: 'x', message_es: 'Guarda los ajustes.' },
        }),
      }),
    );
    await page.getByLabel('Nombre de la tablet').fill('Caja 8');
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await page.getByRole('button', { name: 'Ir a ajustes' }).click();
    await page.getByRole('button', { name: 'Volver sin guardar' }).click();
    await expect(page.getByLabel('Nombre de la tablet')).toBeVisible();
    await expect(page.getByText('Ajustes guardados.')).toHaveCount(0);
  });
});
