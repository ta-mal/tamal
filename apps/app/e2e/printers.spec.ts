import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation, signInDemo, openPlace } from './shell-helpers';
import { test } from './scoped';

/**
 * The printers of a tablet (#167), against the mock API: add a printer by its address, test-print
 * it, say what it prints, and print the corte through the queue. No printer is needed: the test
 * plugs in what the native shell will (`window.tamalPrinterTransport`), a program that records the
 * bytes it is sent and can be told to fail.
 */

async function plugTransport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      sent: { host: string; port: number; text: string; jobId: string }[];
      down: string | null;
      tamalPrinterTransport: unknown;
    };
    w.sent = [];
    w.down = null;
    w.tamalPrinterTransport = {
      send: (r: { host: string; port: number; bytes: Uint8Array; jobId: string }) => {
        if (w.down !== null) return Promise.resolve({ ok: false, reason: w.down });
        w.sent.push({
          host: r.host,
          port: r.port,
          jobId: r.jobId,
          text: new TextDecoder('latin1').decode(r.bytes),
        });
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { sent: { host: string; text: string }[] }).sent);

/**
 * The cashier's tablet already has its printer set up (it lives on the tablet). Seeded after
 * pairing: a tablet that is not paired keeps nothing, so a start before pairing clears it.
 */
async function seedPrinter(page: Page, host: string): Promise<void> {
  // Reload only once the tablet's first download is stored ("Al día"). A reload right after
  // pairing cuts the sync engine off while it holds the local database open, and the next page
  // then cannot open it (SQLITE_CANTOPEN): Caja stays empty. Beto signs in again after this.
  await enter(page, 'Beto', '2222');
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.evaluate((address) => {
    window.localStorage.setItem(
      'tamal.print.config',
      JSON.stringify({
        version: 1,
        printers: [
          {
            id: 'p-caja',
            name: 'Caja',
            host: address,
            port: 9100,
            settings: { model: 'epson', paper: 80 },
          },
        ],
        stations: {},
        receipts: 'p-caja',
      }),
    );
  }, host);
  await page.reload();
}

/**
 * Opens Impresoras once the tablet's navigation has settled. A manager first sees only the POS
 * places (from the staff list on the tablet); when `GET /v1/me` answers, the Negocio group and the
 * group titles appear and push every item down. A click in that moment lands on the item that
 * moved under it (Mesas, in Firefox on a slow runner), so wait for the Negocio group first.
 */
async function goToPrinters(page: Page): Promise<void> {
  // `/v1/me` took over 5 s on a loaded runner (#1345).
  // The POS rail is icons and names only (D26): "Impresoras" appears with the answer.
  await expect(navigation(page).getByRole('button', { name: 'Impresoras' })).toBeVisible({
    timeout: 30_000,
  });
  await navigation(page).getByRole('button', { name: 'Impresoras' }).click();
  await expect(page.getByRole('heading', { name: 'Impresoras', level: 2 })).toBeVisible();
}

async function openPrinters(page: Page): Promise<void> {
  test.setTimeout(150_000); // the waits below can take 30 s each on a loaded runner (#1345)
  await keepSalesOnTablet(page);
  await plugTransport(page);
  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
  await goToPrinters(page);
}

async function addPrinter(page: Page, name: string, host: string, paper = '80 mm'): Promise<void> {
  await page.getByRole('button', { name: 'Agregar impresora' }).click();
  const form = page.getByRole('dialog', { name: 'Agregar impresora' });
  await form.getByLabel('Nombre', { exact: true }).fill(name);
  await form.getByLabel('Dirección (IP o nombre en la red)').fill(host);
  await form.getByLabel('Papel').selectOption({ label: paper });
  await form.getByRole('button', { name: 'Guardar impresora' }).click();
  await expect(page.locator('.printer-row', { hasText: name })).toBeVisible();
}

test.describe('printers (#167)', () => {
  test('a manager adds one by its address and test-prints it', async ({ page }) => {
    await openPrinters(page);
    await expect(page.getByText('Aún no hay impresoras en esta tablet.')).toBeVisible();

    // A wrong address is refused in words and nothing is saved.
    await page.getByRole('button', { name: 'Agregar impresora' }).click();
    const form = page.getByRole('dialog', { name: 'Agregar impresora' });
    await form.getByLabel('Nombre', { exact: true }).fill('Cocina');
    await form.getByLabel('Dirección (IP o nombre en la red)').fill('http://cocina');
    await form.getByRole('button', { name: 'Guardar impresora' }).click();
    await expect(
      form.getByText('Escribe una dirección válida, como 192.168.1.50 o cocina.local.'),
    ).toBeVisible();
    // What was typed is not dropped without asking (#2071).
    await form.getByRole('button', { name: 'Cerrar' }).click();
    await form.getByRole('button', { name: 'Salir sin guardar' }).click();

    await addPrinter(page, 'Cocina', '192.168.1.50');
    const row = page.locator('.printer-row', { hasText: 'Cocina' });
    await expect(row).toContainText('192.168.1.50:9100 · Epson · 80 mm');

    await row.getByRole('button', { name: 'Probar impresión' }).click();
    await expect(row.getByRole('status')).toContainText('La prueba salió en Cocina.');
    const [job] = await sent(page);
    expect(job?.host).toBe('192.168.1.50');
    // The ruler is as long as the 80 mm Epson's 42 columns, and the accents are in the page.
    expect(job?.text).toContain('123456789012345678901234567890123456789012');
    expect(job?.text).not.toContain('1234567890123456789012345678901234567890123');

    // What the setting is, still there after a reload: it lives on the tablet.
    await page.reload();
    await enter(page, 'Marisol', '1111');
    await goToPrinters(page);
    await expect(page.locator('.printer-row', { hasText: 'Cocina' })).toBeVisible();
  });

  test('a printer that does not answer says why, in words', async ({ page }) => {
    await openPrinters(page);
    await addPrinter(page, 'Barra', '192.168.1.51', '58 mm');
    await page.evaluate(() => {
      (window as unknown as { down: string }).down = 'paper_out';
    });
    const row = page.locator('.printer-row', { hasText: 'Barra' });
    await row.getByRole('button', { name: 'Probar impresión' }).click();
    await expect(row.getByRole('alert')).toHaveText(
      'La prueba no salió en Barra: Se acabó el papel.',
    );
  });

  test('assigning a station, editing and removing a printer', async ({ page }) => {
    await openPrinters(page);
    await addPrinter(page, 'Caja', '192.168.1.52');
    await page.getByLabel('Cuenta y recibos').selectOption({ label: 'Caja' });
    await expect(page.getByLabel('Cuenta y recibos')).toHaveValue(/.+/);
    // The demo's stations come from the tablet's own data.
    await expect(page.getByLabel('Cocina', { exact: true })).toBeVisible();
    await page.getByLabel('Cocina', { exact: true }).selectOption({ label: 'Caja' });

    const row = page.locator('.printer-row', { hasText: 'Caja' });
    await row.getByRole('button', { name: 'Editar' }).click();
    const edit = page.getByRole('dialog', { name: 'Editar Caja' });
    await edit.getByLabel('Dirección (IP o nombre en la red)').fill('caja.local');
    await edit.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.locator('.printer-row', { hasText: 'Caja' })).toContainText(
      'caja.local:9100',
    );

    await page
      .locator('.printer-row', { hasText: 'Caja' })
      .getByRole('button', { name: 'Quitar' })
      .click();
    await page.getByRole('button', { name: 'Sí, quitar' }).click();
    await expect(page.getByText('Aún no hay impresoras en esta tablet.')).toBeVisible();
  });

  test("the manager's browser has no printers to set up: it says so and keeps nothing", async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Impresoras');
    await expect(page.getByText('Las impresoras se configuran en cada tablet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Agregar impresora' })).toHaveCount(0);
  });

  test('at 320 px a long name cuts neither the list nor its buttons', async ({ page }) => {
    await openPrinters(page);
    await page.setViewportSize({ width: 320, height: 700 });
    for (const name of ['Impresora de la cocina caliente del segundo piso', 'N'.repeat(60)]) {
      await page.getByRole('button', { name: 'Agregar impresora' }).click();
      const form = page.getByRole('dialog', { name: 'Agregar impresora' });
      await form.getByLabel('Nombre', { exact: true }).fill(name);
      await form.getByLabel('Dirección (IP o nombre en la red)').fill('192.168.1.50');
      await form.getByRole('button', { name: 'Guardar impresora' }).click();
      await page.getByRole('button', { name: 'Quitar' }).last().click();
      const out = await page
        .locator('.printers')
        .evaluate((box) =>
          [...box.querySelectorAll('*')]
            .filter((el) => el.getBoundingClientRect().right > window.innerWidth)
            .map((el) => el.outerHTML.slice(0, 80)),
        );
      expect(out, name).toEqual([]);
      await page.getByRole('button', { name: 'Cancelar' }).click();
    }
  });

  test('the screen has no accessibility violations', async ({ page }) => {
    await openPrinters(page);
    await addPrinter(page, 'Cocina', '192.168.1.50');
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });

  test('the corte prints on the receipts printer, and a second press is a marked copy', async ({
    page,
  }) => {
    await keepSalesOnTablet(page);
    await plugTransport(page);
    await pairByLink(page);
    await seedPrinter(page, '192.168.1.52');
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('1000');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('2');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

    await page.getByRole('button', { name: 'Imprimir corte' }).click();
    await expect.poll(async () => (await sent(page)).length).toBe(1);
    const [first] = await sent(page);
    expect(first?.host).toBe('192.168.1.52');
    expect(first?.text).not.toContain('REIMPRESI');
    await expect(page.getByRole('status').filter({ hasText: 'El corte salió.' })).toBeVisible();

    await page.getByRole('button', { name: 'Imprimir otra copia' }).click();
    await expect.poll(async () => (await sent(page)).length).toBe(2);
    expect((await sent(page))[1]?.text).toContain('REIMPRESI');
  });

  test('a corte held while the printer is off comes out when it is back', async ({ page }) => {
    await keepSalesOnTablet(page);
    await plugTransport(page);
    await pairByLink(page);
    await seedPrinter(page, '192.168.1.53');
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('1000');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('2');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

    await page.evaluate(() => {
      (window as unknown as { down: string }).down = 'offline';
    });
    await page.getByRole('button', { name: 'Imprimir corte' }).click();
    await page.evaluate(() => {
      (window as unknown as { down: string | null }).down = null;
    });
    await expect(page.getByText('La impresora no responde. El corte espera')).toBeVisible();
    // The queue tries again by itself after its first wait (2 s).
    await expect.poll(async () => (await sent(page)).length, { timeout: 15_000 }).toBe(1);
  });
});
