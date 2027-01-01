import { expect, test } from './scoped';
import { openPlace } from './shell-helpers';

/**
 * #319: a register with no camera pairs with a code the manager's phone shows (contract 5.8,
 * v0.44.0). No test here sends a wrong code: every test shares one mock and one caller address,
 * and five wrong codes would stop the others (the limit has its own mock and database tests).
 */
test.describe('pairing a register that has no camera (#319)', () => {
  test('the manager asks for a code, the register types it and pairs', async ({
    page,
    browser,
    baseURL,
  }) => {
    const name = `Caja ${Math.random().toString(36).slice(2, 6)}`;
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await openPlace(page, 'Dispositivos');
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
    await expect(page.getByText('Cargando las tablets…')).toHaveCount(0);

    await page.getByLabel('Nombre de la tablet').fill(name);
    await page.getByLabel('Esta caja no tiene cámara').check();
    await page.getByRole('button', { name: 'Crear código' }).click();
    const shown = page.getByTestId('typed-code');
    await expect(shown).toHaveText(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    await expect(page.getByText(`Escribe este código en la caja “${name}”.`)).toBeVisible();
    await expect(page.getByRole('img', { name: /Escanea este QR/ })).toHaveCount(0);
    const code = (await shown.textContent()) ?? '';

    // The register: a page of its own context, so it is another device.
    const register = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
    });
    const till = await register.newPage();
    await till.goto('/');
    await till.getByRole('button', { name: 'Esta caja no tiene cámara' }).click();
    // Sloppy typing is fine: lower case and no dash.
    await till.getByRole('textbox', { name: 'Código' }).fill(code.replace('-', '').toLowerCase());
    await till.getByRole('button', { name: 'Continuar' }).click();
    await expect(till.getByText('Taquería El Güero, Centro')).toBeVisible();
    // #1432: a typed code is a code, not a QR, on the confirmation too.
    await expect(till.getByText(/^Este código vence en/)).toBeVisible();
    await expect(till.getByText(/\bQR\b/)).toHaveCount(0);
    await till.getByRole('button', { name: 'Vincular', exact: true }).click();
    await expect(till.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await register.close();

    // The code is spent: the manager's screen closes it and lists the register.
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible({ timeout: 10_000 });
  });

  test('something that cannot be a code is refused on the register, with no request', async ({
    page,
  }) => {
    let sent = 0;
    await page.route('**/v1/devices/**', async (route) => {
      sent += 1;
      await route.continue();
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Esta caja no tiene cámara' }).click();
    await page.getByRole('textbox', { name: 'Código' }).fill('K7QM-4XD0'); // 0 is not in the alphabet
    await page.getByRole('button', { name: 'Continuar' }).click();
    await expect(page.getByRole('alert')).toHaveText(/Ese código no es de Tamal/);
    expect(sent).toBe(0);
  });
});
