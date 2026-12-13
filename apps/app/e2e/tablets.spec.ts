import { expect, type Page, test } from '@playwright/test';

/** The manager signs in (demo), makes a QR for `name`, and a second page pairs with it. */
async function pairNamed(page: Page, name: string): Promise<Page> {
  await page.getByLabel('Nombre de la tablet').fill(name);
  const made = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pairing-codes'));
  await page.getByRole('button', { name: 'Crear QR' }).click();
  const { qr_text: qrText } = (await (await made).json()) as { qr_text: string };
  const tablet = await page.context().newPage();
  await tablet.goto(new URL(qrText).pathname + new URL(qrText).hash);
  await tablet.getByRole('button', { name: 'Vincular', exact: true }).click();
  await expect(tablet.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  return tablet;
}

const unique = (what: string) => `${what} ${Math.random().toString(36).slice(2, 6)}`;

test.describe("the manager's tablets (contract 5.8)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/gerente');
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeVisible();
  });

  test('a tablet that pairs with the QR on screen shows up in the list', async ({ page }) => {
    const name = unique('Barra');
    await pairNamed(page, name);
    // The list looks again while the QR is on screen.
    await expect(page.getByText(`“${name}” quedó vinculada.`)).toBeVisible({ timeout: 10_000 });
    // A QR pairs one tablet: it closes once its tablet shows up.
    await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    await expect(page.getByRole('img', { name: /Escanea este QR/ })).toHaveCount(0);
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('Nueva', { exact: true })).toBeVisible();
    await expect(row.getByText(/^Vinculada el \d{1,2} [a-z]{3} \d{4}$/)).toBeVisible();
  });

  test('un-pairing asks first; the tablet says so at its next sync', async ({ page }) => {
    const name = unique('Caja');
    const tablet = await pairNamed(page, name);
    // The list notices the tablet on its own (and closes the spent QR): no click races it.
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 10_000 });
    const unpair = row.getByRole('button', { name: `Desvincular ${name}` });

    // "Cancelar" and Escape keep it, and focus goes back to the row's button.
    await unpair.click();
    await expect(row.getByText(`¿Desvincular “${name}”?`)).toBeVisible();
    await expect(row.getByRole('button', { name: 'Cancelar' })).toBeFocused();
    await row.getByRole('button', { name: 'Cancelar' }).click();
    await expect(unpair).toBeFocused();
    await unpair.click();
    await page.keyboard.press('Escape');
    await expect(unpair).toBeFocused();

    await unpair.click();
    await row.getByRole('button', { name: 'Sí, desvincular' }).click();
    await expect(page.getByText(`“${name}” quedó desvinculada.`)).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Tablets vinculadas' })).toBeFocused();

    await tablet.reload();
    await expect(
      tablet.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible();
  });

  test('a name already in the list is refused before a QR is made', async ({ page }) => {
    const name = unique('Mostrador');
    await pairNamed(page, name);
    await expect(page.getByRole('listitem').filter({ hasText: name })).toBeVisible({
      timeout: 10_000,
    });
    let asked = false;
    page.on('request', (r) => {
      if (r.url().endsWith('/v1/devices/pairing-codes')) asked = true;
    });
    await page.getByLabel('Nombre de la tablet').fill(` ${name.toUpperCase()} `);
    await page.getByRole('button', { name: 'Crear QR' }).click();
    await expect(
      page.getByText(`Ya hay una tablet llamada “${name}”. Usa otro nombre.`),
    ).toBeVisible();
    expect(asked).toBe(false);
  });

  test('a sign-in that ended sends the manager back to sign in', async ({ page }) => {
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) =>
        route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unauthenticated', message: 'expired', message_es: 'Entra de nuevo.' },
          }),
        }),
    );
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await expect(page.getByRole('button', { name: 'Probar como gerente' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('.shell-context')).toHaveCount(0);
  });

  test('a list that cannot load says so and can try again', async ({ page }) => {
    // Every list request fails (the client may retry a GET) until the manager taps the button.
    let offline = true;
    await page.route(
      (url) => url.pathname === '/v1/devices',
      (route) => (offline ? route.abort('internetdisconnected') : route.continue()),
    );
    await page.reload();
    await page.getByRole('button', { name: 'Probar como gerente' }).click();
    await expect(page.getByRole('alert')).toHaveText('No se pudo cargar la lista de tablets.', {
      timeout: 15_000,
    });
    offline = false;
    await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('list')).toBeVisible();
  });
});
