import { expect, type Page } from '@playwright/test';
import { keepSalesOnTablet, pairByLink, enter, typePin } from './helpers';
import { navigation } from './shell-helpers';
import { acceptOpenTablesAsk } from './base';
import { test } from './scoped';

/**
 * The cash drawer (#175), against the mock API: open with a float, a withdrawal typo fixed by a
 * correction that shows on the corte, the blind close, and two tablets each with a shift of its
 * own. The mock is shared and never reset, so each test pairs a tablet of its own and what it
 * writes stays on the tablet (`keepSalesOnTablet`).
 */

async function openCash(page: Page): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
}

async function openShift(page: Page, float: string): Promise<void> {
  await page.getByLabel('Fondo de caja').fill(float);
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

test.describe('cash shifts (#175)', () => {
  test('a withdrawal typo is fixed by a correction, and the blind close shows it on the corte', async ({
    page,
  }) => {
    await openCash(page);
    await openShift(page, '1000');

    await page.getByRole('button', { name: 'Salida de efectivo' }).click();
    const move = page.getByRole('dialog', { name: 'Salida de efectivo' });
    await move.getByLabel('Monto').fill('4500');
    // A reason is needed: refused in words, the sheet stays open.
    await move.getByRole('button', { name: 'Guardar' }).click();
    await expect(move.getByRole('alert')).toHaveText('Elige el motivo.');
    await move.getByLabel('Motivo').selectOption({ label: 'Pago a proveedor' });
    await move.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByTestId('cash-row')).toHaveCount(1);
    await expect(page.getByTestId('cash-row')).toContainText('$4,500.00');

    // It was $450.00: fix it with a correction, never by editing. The withdrawal's own
    // "Corregir", not the opening float's beside "Fondo" (TM-2258).
    await page
      .getByTestId('cash-row')
      .filter({ hasText: '$4,500.00' })
      .getByRole('button', { name: 'Corregir', exact: true })
      .click();
    const fix = page.getByRole('dialog', { name: 'Corregir un movimiento' });
    await fix.getByLabel('Monto correcto').fill('450');
    await fix.getByLabel('Motivo').selectOption({ label: 'Error de captura' });
    await fix.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByTestId('cash-row')).toHaveCount(2);
    await expect(page.getByTestId('cash-row').nth(1)).toContainText('+$4,050.00');

    // The blind close: nothing says what the drawer should hold until the count is saved.
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(count).not.toContainText('Debía haber');
    await expect(count).not.toContainText('Diferencia');
    // Nothing counted yet: the close button waits, so an empty drawer is never saved by a tap.
    await expect(count.getByRole('button', { name: 'Cerrar y ver el corte' })).toBeDisabled();
    // A mis-tap on "−" of an untouched row is not a count of 0 (review of #1412).
    await count.getByRole('button', { name: 'Menos $500.00' }).click();
    await expect(count.getByRole('button', { name: 'Cerrar y ver el corte' })).toBeDisabled();
    await count.getByLabel('Cuántos $500.00').fill('1');
    // D23: Enter moves the pad to the next row on its own; − and + step a count.
    await count.getByLabel('Cuántos $500.00').press('Enter');
    await expect(count.getByLabel('Cuántos $200.00')).toBeFocused();
    await count.getByLabel('Cuántos $200.00').fill('1');
    await count.getByRole('button', { name: 'Más $200.00' }).click();
    await expect(count.getByLabel('Cuántos $200.00')).toHaveValue('2');
    await count.getByRole('button', { name: 'Menos $200.00' }).click();
    await count.getByRole('button', { name: 'Más $200.00' }).click();
    await count.getByLabel('Cuántos $100.00').fill('1');
    await count.getByLabel('Cuántos $50.00').fill('1');
    await expect(page.getByTestId('counted-total')).toContainText('$1,050.00');
    await expect(count).not.toContainText('Debía haber');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

    // 1,000 float - 4,500 + 4,050 = 550 expected; 1,050 counted; 500 over.
    await expect(page.getByTestId('result-expected')).toHaveText('$550.00');
    await expect(page.getByTestId('result-counted')).toHaveText('$1,050.00');
    await expect(page.getByTestId('result-difference')).toHaveText('Sobra $500.00');
    await expect(page.getByText('Diferencia', { exact: true })).toBeVisible();
    const ticket = page.getByTestId('cash-ticket');
    await expect(ticket).toContainText('Corrección');
    await expect(ticket).toContainText(/Corrección Error/);
    await expect(ticket).toContainText('4,050.00');

    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  });

  test('a drawer counted wrong is counted again with a reason, from the corte and later from Caja (#175)', async ({
    page,
  }) => {
    test.setTimeout(75_000);
    // The close must reach the server before it is counted again (a recount alone would hide the
    // first count), so this tablet pushes its shift: only the shift, no sale is made here.
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await openShift(page, '1000');
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('1'); // $500.00 counted of $1,000.00
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-difference')).toHaveText('Falta $500.00');

    const open = page.getByRole('button', { name: 'Volver a contar el cajón' });
    const again = page.getByRole('dialog', { name: 'Contar el cajón otra vez' });
    // Until the server confirms the close the button is off and says why (#1019); then it opens.
    await expect(open).toBeEnabled({ timeout: 40_000 });
    await expect(page.getByTestId('recount-blocked')).toBeHidden();
    await open.click();
    await again.getByLabel('Cuántos $500.00').fill('2');
    await again.getByLabel('Por qué lo cuentas otra vez').fill('Faltó un billete de $500');
    // Beto saw the difference, so a manager's PIN saves it (#175 "recontar-pin": recount-pin.spec)
    await again.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
    await expect(page.getByText('Cuadra', { exact: true })).toBeVisible();

    // With no shift open, Caja offers the last closed shift again.
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
    await page.getByRole('button', { name: 'Ver el corte del último turno' }).click();
    await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
  });

  test('a closed shift the server holds says so on the corte, with no recount offered (#1067)', async ({
    page,
  }) => {
    test.setTimeout(75_000);
    // The close this tablet pushes is remembered, so the pull below can bring it back held.
    await page.addInitScript(() => {
      const w = window as unknown as { closedShift?: unknown };
      const send = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (new URL(url, window.location.href).pathname === '/v1/pos/sync/push') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            shifts?: { status: string }[];
          };
          const closed = body.shifts?.find((s) => s.status === 'closed');
          if (closed !== undefined) w.closedShift = closed;
        }
        return send(input, init);
      };
    });
    let held: unknown = null;
    await page.route('**/v1/pos/sync/pull**', async (route) => {
      const response = await route.fetch();
      if (held === null) {
        await route.fulfill({ response });
        return;
      }
      const body = (await response.json()) as { changes: { shifts?: unknown[] } };
      body.changes.shifts = [held];
      await route.fulfill({ response, json: body });
    });
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await openShift(page, '1000');
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('2');
    await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
    await expect(page.getByTestId('result-difference')).toBeVisible();
    // Nothing is said while the shift is not held, and the recount is offered once the server has it.
    await expect(page.getByTestId('cash-held')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
      timeout: 40_000,
    });

    // The server answers that the shift is held (`sync_conflict`): the corte says so.
    const closed = await page.evaluate(
      () => (window as unknown as { closedShift?: object }).closedShift,
    );
    expect(closed).toBeTruthy();
    held = { ...closed, flags: ['sync_conflict'] };
    await expect(page.getByTestId('cash-held')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('cash-held')).toContainText('quedó detenido');
    await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toHaveCount(0);
  });

  test('the tablet offers no shift to open until its first download is stored (#739)', async ({
    page,
  }) => {
    await keepSalesOnTablet(page);
    let calls = 0;
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Pairing waits for its own snapshot (the lock screen's staff list): the first one passes.
    // The sync engine's comes after that, and every later one is held here.
    await page.route('**/v1/pos/snapshot**', async (route) => {
      calls += 1;
      if (calls > 1) await held;
      await route.continue();
    });
    await pairByLink(page);
    // The download is held here: the floor is not drawn until `release()`.
    await enter(page, 'Beto', '2222', { lands: false });
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    // Before the download is stored, Beto is not in the tablet's own staff list: opening would
    // be refused with "No tienes permiso", so the form is not offered yet.
    await expect(page.getByRole('heading', { name: 'Caja' })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole('button', { name: 'Abrir turno' })).toHaveCount(0);
    release();
    await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
    await openShift(page, '1000');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a person without the cash permission has a manager type a PIN for each movement (#1028)', async ({
    page,
  }) => {
    await keepSalesOnTablet(page);
    // The tablet's staff list says Beto may open a shift but not move cash.
    await page.route('**/v1/pos/snapshot**', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        staff: { display_name: string; permissions: string[] }[];
      };
      for (const person of body.staff) {
        if (person.display_name === 'Beto') {
          person.permissions = person.permissions.filter((p) => p !== 'pos.cash_movement');
        }
      }
      await route.fulfill({ response, json: body });
    });
    // and so does the server's word on what he may do
    await page.route('**/v1/me', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { permissions: string[] };
      body.permissions = body.permissions.filter((p) => p !== 'pos.cash_movement');
      await route.fulfill({ response, json: body });
    });
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await openShift(page, '1000');

    await page.getByRole('button', { name: 'Salida de efectivo' }).click();
    const move = page.getByRole('dialog', { name: 'Salida de efectivo' });
    await expect(move.getByRole('button', { name: 'Guardar' })).toHaveCount(0);
    await move.getByLabel('Monto').fill('45');
    await move.getByLabel('Motivo').selectOption({ label: 'Pago a proveedor' });
    await move.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(move).toContainText('PIN incorrecto');
    await expect(page.getByTestId('cash-row')).toHaveCount(0);
    await typePin(page, '1111');
    await expect(page.getByTestId('cash-row')).toHaveCount(1);
    await expect(page.getByTestId('cash-row')).toContainText('$45.00');
  });

  test('an open shift is still there after the tablet reloads', async ({ page }) => {
    await openCash(page);
    await openShift(page, '500');
    // A reload keeps the open shift: it lives on the tablet, with no network needed. TM-1563: it
    // waits on the tablet (its push fails), so the chip says so, not "Al día".
    await expect(page.getByText('No se pudo sincronizar', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Beto', '2222');
    await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('two tablets each hold a shift of their own', async ({ page, browser, baseURL }) => {
    await openCash(page);
    await openShift(page, '1000');
    await page.getByRole('button', { name: 'Entrada de efectivo' }).click();
    const move = page.getByRole('dialog', { name: 'Entrada de efectivo' });
    await move.getByLabel('Monto').fill('200');
    await move.getByLabel('Motivo').selectOption({ label: 'Cambio' });
    await move.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByTestId('cash-row')).toHaveCount(1);

    const other = await browser.newContext({ baseURL: baseURL ?? '', locale: 'es-MX' });
    try {
      const second = await other.newPage();
      await acceptOpenTablesAsk(second); // #1822: other tests' tables are open on the mock
      await openCash(second);
      // The second tablet has no shift of its own yet, even though the first one has.
      await openShift(second, '300');
      await expect(second.getByTestId('cash-row')).toHaveCount(0);
      await expect(page.getByTestId('cash-row')).toHaveCount(1);

      // Each closes with its own count: the first expects 1,200, the second 300.
      await second.getByRole('button', { name: 'Cerrar turno' }).click();
      const count = second.getByRole('dialog', { name: 'Contar el cajón' });
      await count.getByLabel('Cuántos $200.00').fill('1');
      await count.getByLabel('Cuántos $100.00').fill('1');
      await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(second.getByTestId('result-expected')).toHaveText('$300.00');
      await expect(second.getByTestId('result-difference')).toHaveText('Cuadra');
    } finally {
      await other.close();
    }
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  });

  test('a close sheet already open shows the too-big notice when a sync pushes the sum past the cap (#1000)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openCash(page);
    // Remember the shift's id from the push the tablet tries (it fails, see keepSalesOnTablet).
    await page.addInitScript(() => {
      const w = window as unknown as { shiftId?: string };
      const send = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (new URL(url, window.location.href).pathname === '/v1/pos/sync/push') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            shifts?: { id: string }[];
          };
          const id = body.shifts?.[0]?.id;
          if (id !== undefined) w.shiftId = id;
        }
        return send(input, init);
      };
    });
    let flood: string | null = null;
    await page.route('**/v1/pos/sync/pull**', async (route) => {
      const response = await route.fetch();
      if (flood === null) {
        await route.fulfill({ response });
        return;
      }
      const body = (await response.json()) as { changes: { cash_movements?: unknown[] } };
      body.changes.cash_movements = [
        {
          id: '0b6f1d5e-6f3a-4a52-9c1e-2f4d8f0a1c77',
          shift_id: flood,
          kind: 'cash_in',
          amount: Number.MAX_SAFE_INTEGER,
          reason_code: 'change_fund',
          created_at: new Date().toISOString(),
          created_by: 'e2e',
          device_id: 'e2e',
        },
      ];
      await route.fulfill({ response, json: body });
    });
    await openShift(page, '1000');
    // The push carrying the shift comes with the next sync cycle; the shift's id is on the page.
    await page.reload();
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();
    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await count.getByLabel('Cuántos $500.00').fill('1');
    await expect(count.getByRole('alert')).toHaveCount(0);

    // The shift's id: the pull below needs it, and the tablet shows it nowhere.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { shiftId?: string }).shiftId ?? ''), {
        timeout: 30_000,
      })
      .not.toBe('');
    flood = await page.evaluate(() => (window as unknown as { shiftId: string }).shiftId);
    // The tablet pulls every few seconds: the open sheet says what Caja says, not a generic error.
    await expect(count.getByRole('alert')).toContainText(
      'suma más de lo que el sistema puede contar',
      {
        timeout: 20_000,
      },
    );
    await expect(count.getByRole('button', { name: 'Cerrar y ver el corte' })).toBeDisabled();
    await expect(page.getByTestId('cash-too-big')).toBeVisible();
  });
});
