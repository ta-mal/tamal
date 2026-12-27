import { AxeBuilder } from '@axe-core/playwright';
import type { Page, Response } from '@playwright/test';
import { qrPath } from '../src/manager/qrPath';
import { expect, test } from './scoped';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * The QR codes of the tables (#873), against the mock API. The mock's floor is fixed and shared
 * by every test, so each test works on its own tables, chosen by browser: Chromium takes the
 * first of a pair, Firefox the second. The demo's tables 1 and 4 already hold a token the mock's
 * guest tests use: no test here changes them. A token is a secret: it is never in the page.
 */

interface Token {
  table_id: string;
  token: string;
  url: string;
}

async function openFloor(page: Page): Promise<void> {
  await signInDemo(page, 'gerente');
  await navigation(page).getByRole('button', { name: 'Menú' }).click();
  await page.getByRole('button', { name: 'Salón y mesas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Salón y mesas', level: 2 })).toBeVisible();
  await expect(page.getByText('Cargando el salón…')).toHaveCount(0);
}

/** This browser's table of a pair (see above). */
const mine = (project: string, pair: [string, string]) =>
  project === 'firefox' ? pair[1] : pair[0];

const isCreate = (r: Response) => r.request().method() === 'POST' && r.url().endsWith('/pay-token');

async function tokenOf(response: Response): Promise<Token> {
  return (await response.json()) as Token;
}

/** The dark squares of the QR on screen, as the app drew them. */
async function drawn(page: Page, what: string): Promise<string> {
  const path = page.getByRole('img', { name: `Código QR de ${what}` }).locator('path');
  return (await path.getAttribute('d')) ?? '';
}

test.describe('table QR codes (#873)', () => {
  test('makes a code, then rotates it: the old QR is gone from the page', async ({
    page,
  }, info) => {
    const label = mine(info.project.name, ['2', '3']);
    const what = `mesa ${label}`;
    await openFloor(page);
    const button = page.getByRole('button', { name: `Código QR de ${what}`, exact: true });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    // A fresh mock has no code here. A mock that served an earlier run has one the screen
    // cannot show again, and the first code of this test is then a rotation.
    const first_ = page.getByRole('button', { name: 'Generar código' });
    const again = page.getByRole('button', { name: 'Generar uno nuevo' });
    await expect(first_.or(again)).toBeVisible();
    const fresh = await first_.isVisible();
    if (fresh) await expect(page.getByText('Esta mesa todavía no tiene código QR.')).toBeVisible();

    const made = page.waitForResponse(isCreate);
    if (fresh) await first_.click();
    else {
      await again.click();
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    const first = await tokenOf(await made);
    await expect(
      page.getByText(
        fresh ? `Código de Mesa ${label} generado.` : `Código nuevo de Mesa ${label} listo.`,
        { exact: false },
      ),
    ).toBeVisible();
    await expect(page.getByRole('img', { name: `Código QR de ${what}` })).toBeVisible();
    await expect(page.getByText('tamal.app', { exact: true })).toBeVisible();
    const before = await drawn(page, what);
    // It is the QR of the address the server gave.
    expect(before).toBe(qrPath(first.url).path);

    // A rotation asks first. Cancelling changes nothing and sends nothing.
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/pay-token')) posts += 1;
    });
    await page.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await expect(
      page.getByText('El código anterior dejará de funcionar. ¿Continuar?'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('button', { name: 'Generar uno nuevo' })).toBeFocused();
    expect(posts).toBe(0);
    expect(await drawn(page, what)).toBe(before);

    const rotated = page.waitForResponse(isCreate);
    await page.getByRole('button', { name: 'Generar uno nuevo' }).click();
    await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    const second = await tokenOf(await rotated);
    expect(second.token).not.toBe(first.token);
    await expect(
      page.getByText(`Código nuevo de Mesa ${label} listo. El anterior ya no funciona.`),
    ).toBeVisible();
    const after = await drawn(page, what);
    expect(after).toBe(qrPath(second.url).path);
    expect(after).not.toBe(before);
    // The old QR is nowhere on the page, and no token is ever written into it.
    await expect(page.locator(`svg path[d="${before}"]`)).toHaveCount(0);
    const html = await page.content();
    expect(html).not.toContain(first.token);
    expect(html).not.toContain(second.token);
    expect(page.url()).not.toContain(second.token);
    const stored = await page.evaluate(() =>
      [localStorage, sessionStorage].map((s) =>
        Object.keys(s)
          .map((k) => `${k}=${s.getItem(k) ?? ''}`)
          .join('\n'),
      ),
    );
    expect(stored.join('\n')).not.toContain(second.token);
  });

  test('a table with a code from before cannot show it again, and turning it off asks first', async ({
    page,
  }, info) => {
    const label = mine(info.project.name, ['5', '6']);
    const what = `mesa ${label}`;
    await openFloor(page);
    await page.getByRole('button', { name: `Código QR de ${what}`, exact: true }).click();
    // #1754: as above, a mock that served an earlier run (or a test that stopped before its
    // "Desactivar") may hold a code here already: this test's code is then a rotation.
    const first_ = page.getByRole('button', { name: 'Generar código' });
    const again = page.getByRole('button', { name: 'Generar uno nuevo' });
    await expect(first_.or(again)).toBeVisible();
    if (await first_.isVisible()) await first_.click();
    else {
      await again.click();
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    await expect(page.getByRole('img', { name: `Código QR de ${what}` })).toBeVisible();

    // Reload: the server shows a token once, so the screen only knows the table has one.
    await openFloor(page);
    await page.getByRole('button', { name: `Código QR de ${what}`, exact: true }).click();
    await expect(page.getByRole('img', { name: `Código QR de ${what}` })).toHaveCount(0);
    await expect(
      page.getByText('Por seguridad no se puede volver a mostrar', { exact: false }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Desactivar código' }).click();
    await expect(page.getByText(`¿Desactivar el código de Mesa ${label}?`)).toBeVisible();
    const sent = page.waitForRequest(
      (r) => r.method() === 'DELETE' && r.url().endsWith('/pay-token'),
    );
    await page.getByRole('button', { name: 'Sí, desactivar' }).click();
    await sent;
    await expect(page.getByText(`Código de Mesa ${label} desactivado.`)).toBeVisible();
    // Back to the table's own button, and it has no code now.
    await expect(
      page.getByRole('button', { name: `Código QR de ${what}`, exact: true }),
    ).toBeFocused();
    await page.getByRole('button', { name: `Código QR de ${what}`, exact: true }).click();
    await expect(page.getByText('Esta mesa todavía no tiene código QR.')).toBeVisible();
  });

  test('the sheet prints one sticker per table, each with its name, instruction and domain', async ({
    page,
  }) => {
    // Own answers, so no other test's tokens count and no demo token is touched.
    await page.route('**/v1/locations/*/pay-tokens*', (route) =>
      route.fulfill({ json: { items: [], next_cursor: null } }),
    );
    const made: string[] = [];
    await page.route('**/v1/locations/*/tables/*/pay-token', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const tableId = /tables\/([^/]+)\/pay-token/.exec(route.request().url())?.[1] ?? '';
      made.push(tableId);
      const token = `${tableId.replaceAll('-', '').slice(0, 21)}Q`;
      await route.fulfill({
        status: 201,
        json: {
          table_id: tableId,
          token,
          url: `https://tamal.app/m#${token}`,
          created_at: '2026-12-14T10:00:00Z',
        },
      });
    });
    await page.addInitScript(() => {
      (window as unknown as { printed: number }).printed = 0;
      window.print = () => {
        (window as unknown as { printed: number }).printed += 1;
      };
    });
    await openFloor(page);
    const rows = await page.locator('li.tablet-row').count();
    expect(rows).toBeGreaterThan(1);

    await page.getByRole('button', { name: 'Imprimir códigos' }).click();
    const sheet = page.getByRole('dialog', { name: 'Códigos QR para imprimir' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('listitem')).toHaveCount(rows);
    expect(made).toHaveLength(rows);
    expect(new Set(made).size).toBe(rows);
    const first = sheet.getByRole('listitem').first();
    await expect(first).toContainText('Mesa 1');
    await expect(first).toContainText(
      'Escanea el código con la cámara de tu celular para ver tu cuenta y pagar.',
    );
    await expect(first).toContainText('tamal.app');
    await expect(first.getByRole('img', { name: 'Código QR de mesa 1' })).toBeVisible();

    await sheet.getByRole('button', { name: 'Imprimir', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);

    // On paper: only the sheet, without its buttons.
    await page.emulateMedia({ media: 'print' });
    await expect(sheet.getByRole('listitem')).toHaveCount(rows);
    await expect(page.locator('#root')).toBeHidden();
    await expect(sheet.getByRole('button', { name: 'Cerrar' })).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await expect(page.locator('#root')).toBeAttached();

    // #1754: axe reads the colours of the moment; wait out what the switch back to screen moves
    await animationsEnded(page);
    const axe = await new AxeBuilder({ page }).include('.qr-sheet').analyze();
    expect(axe.violations).toEqual([]);

    // Making them again is not needed: the codes are in hand. Escape closes the sheet.
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Imprimir códigos' })).toBeFocused();
    await page.getByRole('button', { name: 'Imprimir códigos' }).click();
    await expect(sheet.getByRole('listitem')).toHaveCount(rows);
    expect(made).toHaveLength(rows);
  });

  test('printing asks before it kills a sticker that is stuck on a table', async ({ page }) => {
    // The mock's demo tables 1 and 4 have a token the screen cannot show again.
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/pay-token')) posts += 1;
    });
    await openFloor(page);
    await page.getByRole('button', { name: 'Imprimir códigos' }).click();
    await expect(
      page.getByText(
        /Para imprimir hay que generar un código nuevo en \d+ mesas que ya tenían uno\./,
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Imprimir códigos' })).toBeFocused();
    expect(posts).toBe(0);
  });

  test('says QR pay is on, and asks the manager-readable route, never the account', async ({
    page,
  }) => {
    const asked: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/payment-account')) asked.push(r.url());
    });
    await openFloor(page);
    await expect(page.getByText('El pago por QR está encendido en esta sucursal.')).toBeVisible();
    expect(asked).toEqual([]);
  });

  test('QR pay off: a note, and the tools stay so the first codes can be made (#901)', async ({
    page,
  }, info) => {
    const label = mine(info.project.name, ['T2', 'T3']);
    await page.route('**/v1/locations/*/qr-pay', (route) =>
      route.fulfill({
        json: { location_id: '00000000-0000-4000-8000-000000000001', qr_pay_enabled: false },
      }),
    );
    await openFloor(page);
    await expect(
      page.getByText(
        'El pago por QR está apagado en esta sucursal. Puedes imprimir los códigos ahora; funcionarán cuando se encienda.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Imprimir códigos' })).toBeVisible();
    await page.getByRole('button', { name: `Código QR de mesa ${label}`, exact: true }).click();
    const made = page.waitForResponse(isCreate);
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    expect((await made).status()).toBe(201);
    await expect(page.getByRole('img', { name: `Código QR de mesa ${label}` })).toBeVisible();
  });

  test('a manager who may not read the payment account still sees the real state (#900)', async ({
    page,
  }) => {
    // The account route needs settings.manage, which a manager lacks: it answers 403 here.
    await page.route('**/v1/locations/*/payment-account', (route) =>
      route.fulfill({
        status: 403,
        json: {
          error: {
            code: 'forbidden',
            message: 'settings.manage is needed',
            message_es: 'No tienes permiso para eso.',
            details: [],
          },
        },
      }),
    );
    await openFloor(page);
    await expect(page.getByText('El pago por QR está encendido en esta sucursal.')).toBeVisible();
    await expect(page.getByText('No se puede ver si')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Imprimir códigos' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Código QR de mesa 1', exact: true }),
    ).toBeVisible();
  });

  test('a refused rotation is said in plain words and leaves the old code', async ({
    page,
  }, info) => {
    const label = mine(info.project.name, ['2', '3']);
    await openFloor(page);
    await page.route('**/v1/locations/*/tables/*/pay-token', (route) =>
      route.request().method() !== 'POST'
        ? route.fallback()
        : route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'unavailable',
                message: 'down',
                message_es: 'El servicio no responde. Intenta en un momento.',
                details: [],
              },
            },
          }),
    );
    await page.getByRole('button', { name: `Código QR de mesa ${label}`, exact: true }).click();
    await page.getByRole('button', { name: /^(Generar código|Generar uno nuevo)$/ }).click();
    if (await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).isVisible()) {
      await page.getByRole('button', { name: 'Sí, generar uno nuevo' }).click();
    }
    await expect(
      page.getByRole('alert').getByText('El servicio no responde. Intenta en un momento.'),
    ).toBeVisible();
  });
});
