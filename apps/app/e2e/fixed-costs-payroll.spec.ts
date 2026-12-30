import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Gastos y nómina › Costos fijos and Nómina (#1117) against the mock API (it answers
 * a create with the stored row but keeps no memory; the screen shows the API's own answer).
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

async function openView(page: Page, view: 'Costos fijos' | 'Nómina'): Promise<void> {
  await signInDemo(page, 'dueño');
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) await direct.click();
  else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  }
  const sections = navigation(page).getByRole('group', { name: 'Secciones de Finanzas' });
  if ((await sections.count()) > 0)
    await sections.getByRole('button', { name: 'Gastos y nómina' }).click();
  else await page.getByRole('button', { name: 'Gastos y nómina' }).click();
  // Gastos stays the default view
  await expect(page.getByRole('heading', { name: 'Gastos de este mes' })).toBeVisible();
  await page.getByRole('tab', { name: view }).click();
  await animationsEnded(page); // the view slides in, and axe reads colours
}

const settled = (sheet: ReturnType<Page['getByRole']>) =>
  sheet.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)));

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`costos fijos y nómina at ${name}`, () => {
    test.use({ viewport: size });

    test('adds a fixed cost with integer centavos and lists it', async ({ page }) => {
      await openView(page, 'Costos fijos');
      await expect(
        page.getByRole('list', { name: 'Costos fijos vigentes y por empezar' }),
      ).toContainText('Renta del local');
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/fijos-lista-${name}.png` });
      await page.getByRole('button', { name: /Nuevo costo fijo/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nuevo costo fijo' });
      await settled(sheet);
      await expect(
        sheet.getByText(
          'Con factura, escribe el monto sin IVA. Sin factura, el total que pagaste.',
        ),
      ).toBeVisible();
      await expect(sheet.getByTestId('ledger-amount')).toHaveAccessibleDescription(
        'Con factura, escribe el monto sin IVA. Sin factura, el total que pagaste.',
      );
      await expect(sheet.getByRole('button', { name: 'Guardar' })).toBeInViewport({ ratio: 1 });
      await sheet.getByLabel('Nombre').fill('Internet');
      for (const d of ['1', '2', '5', '0', '5', '0'])
        await sheet.getByRole('button', { name: d, exact: true }).click();
      await sheet.getByLabel('Categoría').selectOption({ index: 1 });
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/fijos-sheet-${name}.png` });
      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/recurring-expenses') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      const body = (await posted).postDataJSON() as Record<string, unknown>;
      expect(body).toMatchObject({ name: 'Internet', amount: 125050, starts_on: '2026-12-01' });
      expect(Number.isInteger(body.amount)).toBe(true);
      await expect(sheet).toBeHidden();
      await expect(
        page.getByRole('list', { name: 'Costos fijos vigentes y por empezar' }),
      ).toContainText('Internet');
      await expect(
        page.getByRole('list', { name: 'Costos fijos vigentes y por empezar' }),
      ).toContainText('$1,250.50');
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/fijos-guardado-${name}.png` });
    });

    test('adds a payroll period and lists it by period', async ({ page }) => {
      await openView(page, 'Nómina');
      const list = page.getByRole('list', { name: 'Nómina por periodo' });
      await expect(list).toContainText('23 nov – 29 nov 2026');
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/nomina-lista-${name}.png` });
      await page.getByRole('button', { name: /Nueva nómina/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nueva nómina' });
      await settled(sheet);
      await expect(
        sheet.getByText('Incluye IMSS, aguinaldo y prestaciones, no solo lo que depositas.'),
      ).toBeVisible();
      await expect(sheet.getByTestId('ledger-amount')).toHaveAccessibleDescription(
        'Incluye IMSS, aguinaldo y prestaciones, no solo lo que depositas.',
      );
      await expect(sheet.getByRole('button', { name: 'Guardar' })).toBeInViewport({ ratio: 1 });
      for (const d of ['9', '0', '0', '0', '0', '0', '0'])
        // $90,000.00
        await sheet.getByRole('button', { name: d, exact: true }).click();
      await expect(sheet.getByLabel('Del')).toHaveValue('2026-11-23');
      await expect(sheet.getByLabel('Al')).toHaveValue('2026-11-29');
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/nomina-sheet-${name}.png` });
      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/payroll') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      const body = (await posted).postDataJSON() as Record<string, unknown>;
      expect(body).toMatchObject({
        amount: 9000000,
        period_start: '2026-11-23',
        period_end: '2026-11-29',
      });
      await expect(sheet).toBeHidden();
      await expect(list).toContainText('$90,000.00');
    });

    test('is axe clean, with the sheet open too', async ({ page }) => {
      await openView(page, 'Costos fijos');
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.getByRole('button', { name: /Nuevo costo fijo/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nuevo costo fijo' });
      await settled(sheet);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  });
}

test('an edit sends the version; a 409 says someone else changed it and Recargar refreshes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Costos fijos');
  let patched: Record<string, unknown> = {};
  await page.route('**/v1/finance/recurring-expenses/*', (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patched = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'version_conflict', message: 'x', message_es: 'Versión vieja.' },
      }),
    });
  });
  await page.getByRole('button', { name: /Renta del local/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar costo fijo' });
  await settled(sheet);
  await sheet.getByRole('button', { name: 'Borrar' }).click();
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet.getByRole('alert')).toHaveText(
    'Alguien más cambió este registro. Recarga para ver lo último.',
  );
  expect(patched).toMatchObject({ version: 1, amount: 300000 });
  expect(patched).not.toHaveProperty('applies_from');
  await expect(sheet.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Recargar' }).click();
  await expect(sheet).toBeHidden();
  await expect(
    page.getByRole('list', { name: 'Costos fijos vigentes y por empezar' }),
  ).toContainText('$30,000.00');
});

test('a payroll edit also sends the version and handles a 409', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  let patched: Record<string, unknown> = {};
  await page.route('**/v1/finance/payroll/*', (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patched = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'version_conflict', message: 'x', message_es: 'Versión vieja.' },
      }),
    });
  });
  await page.getByRole('button', { name: /\$28,500\.00/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  await sheet.getByRole('button', { name: 'Borrar' }).click();
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Alguien más cambió este registro');
  expect(patched).toEqual({ version: 1, amount: 285000 });
});

test('Eliminar asks first: Cancelar keeps the entry, confirming sends DELETE and removes it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  const list = page.getByRole('list', { name: 'Nómina por periodo' });
  const row = page.getByRole('button', { name: /\$28,500\.00/ });
  await row.click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  const deleted: string[] = [];
  await page.route('**/v1/finance/payroll/*', (route) => {
    if (route.request().method() === 'DELETE') deleted.push(route.request().url());
    return route.continue();
  });
  await sheet.getByRole('button', { name: 'Eliminar' }).click();
  await expect(sheet).toContainText('¿Eliminar la nómina de');
  await expect(sheet).toContainText('Ya no contará en el estado de resultados.');
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/nomina-eliminar.png` });
  await sheet.getByRole('button', { name: 'Cancelar' }).click();
  expect(deleted).toEqual([]);
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Eliminar' }).click();
  const sent = page.waitForRequest((r) => r.method() === 'DELETE');
  await sheet.getByRole('button', { name: 'Eliminar' }).last().click();
  const id = new URL((await sent).url()).pathname.split('/').pop();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await expect(sheet).toBeHidden();
  await expect(row).toHaveCount(0);
  await expect(list).toHaveCount(0); // the demo's only entry: the list is empty now
  // a toast in the bottom-right corner that goes away by itself
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Nómina eliminada' });
  await expect(toast).toBeVisible();
  const edges = await toast.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { right: innerWidth - r.right, bottom: innerHeight - r.bottom };
  });
  expect(edges.right).toBeLessThan(48);
  expect(edges.bottom).toBeLessThan(120);
  await expect(toast).toHaveCount(0, { timeout: 8_000 });
});

test('a failed Eliminar shows the server message and keeps the sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  await page.route('**/v1/finance/payroll/*', (route) =>
    route.request().method() !== 'DELETE'
      ? route.continue()
      : route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'conflict', message: 'x', message_es: 'Ya está cerrada.' },
          }),
        }),
  );
  await page.getByRole('button', { name: /\$28,500\.00/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  await sheet.getByRole('button', { name: 'Eliminar' }).click();
  await sheet.getByRole('button', { name: 'Eliminar' }).last().click();
  await expect(sheet.getByRole('alert')).toContainText('Ya está cerrada.');
  await expect(sheet).toBeVisible();
});

test('empty and failed lists say so, with the add button and a retry', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/v1/finance/payroll?*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' }),
  );
  await openView(page, 'Nómina');
  await expect(page.getByText('Aún no hay nómina')).toBeVisible();
  await expect(page.getByRole('button', { name: /Nueva nómina/ })).toBeVisible();
  await page.unroute('**/v1/finance/payroll?*');
  await page.route('**/v1/finance/recurring-expenses?*', (route) => route.abort());
  await page.getByRole('tab', { name: 'Costos fijos' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.unroute('**/v1/finance/recurring-expenses?*');
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(
    page.getByRole('list', { name: 'Costos fijos vigentes y por empezar' }),
  ).toBeVisible();
});

test('offline disables Guardar and says Sin conexión', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Costos fijos');
  await page.getByRole('button', { name: /Nuevo costo fijo/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Nuevo costo fijo' });
  await settled(sheet);
  await page.context().setOffline(true);
  await expect(sheet.getByRole('button', { name: 'Sin conexión' })).toBeDisabled();
  await page.context().setOffline(false);
});

test('Escape in the Eliminar question closes only the question, not the sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  await page.getByRole('button', { name: /\$28,500\.00/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  await sheet.getByRole('button', { name: 'Eliminar' }).click();
  await expect(sheet.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toContainText('¿Eliminar la nómina de');
});

test('a 404 on DELETE counts as already deleted', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  await page.route('**/v1/finance/payroll/*', (route) =>
    route.request().method() !== 'DELETE'
      ? route.continue()
      : route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'not_found', message: 'x', message_es: 'No existe.' },
          }),
        }),
  );
  await page.getByRole('button', { name: /\$28,500\.00/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  await sheet.getByRole('button', { name: 'Eliminar' }).click();
  await sheet.getByRole('button', { name: 'Eliminar' }).last().click();
  await expect(sheet).toBeHidden();
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Nómina eliminada' }),
  ).toBeVisible();
});

test('offline disables Eliminar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openView(page, 'Nómina');
  await page.getByRole('button', { name: /\$28,500\.00/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar nómina' });
  await settled(sheet);
  await page.context().setOffline(true);
  await expect(sheet.getByRole('button', { name: 'Eliminar' })).toBeDisabled();
  await page.context().setOffline(false);
});
