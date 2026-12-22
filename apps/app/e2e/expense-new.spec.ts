import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas › Gastos y nómina › Nuevo gasto (#1115) against the mock API (which answers the
 * create with the stored row but keeps no memory; the screen shows the API's own answer).
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

async function openExpenses(page: Page): Promise<void> {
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
  await expect(page.getByRole('heading', { name: 'Gastos de este mes' })).toBeVisible();
}

// The mock's demo day is 2026-12-01: freeze the browser clock there so the month never drifts.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`nuevo gasto at ${name}`, () => {
    test.use({ viewport: size });

    test('lists the month and records an expense in a few taps', async ({ page }) => {
      await openExpenses(page);
      await expect(page.getByRole('list', { name: 'Gastos de este mes' })).toBeVisible();
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/gastos-lista-${name}.png` });

      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/expenses') && r.method() === 'POST',
      );
      await page.getByRole('button', { name: /Nuevo gasto/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nuevo gasto' });
      await expect(sheet).toBeVisible();

      // the whole keypad is in view, below the amount, with no scrolling (measured after the sheet slides in)
      await sheet.evaluate((d) =>
        Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      const one = await sheet.getByRole('button', { name: '1', exact: true }).boundingBox();
      const amountBox = await sheet.getByTestId('expense-amount').boundingBox();
      const dialog = await sheet.boundingBox();
      const foot = await sheet.getByRole('button', { name: 'Guardar' }).boundingBox();
      if (one === null || amountBox === null || dialog === null || foot === null)
        throw new Error('boxes');
      expect(one.y).toBeGreaterThanOrEqual(amountBox.y + amountBox.height);
      expect(one.height).toBeGreaterThanOrEqual(47.5);
      expect(one.y + one.height).toBeLessThanOrEqual(foot.y);
      expect(one.y + one.height).toBeLessThanOrEqual(dialog.y + dialog.height);
      // the form says what to write (#1371), and Guardar stays in view under it
      const hint = 'Con factura, escribe el monto sin IVA. Sin factura, el total que pagaste.';
      await expect(sheet.getByText(hint)).toBeVisible();
      await expect(sheet.getByTestId('expense-amount')).toHaveAccessibleDescription(hint);
      await expect(sheet.getByRole('button', { name: 'Guardar' })).toBeInViewport({ ratio: 1 });
      // typing the amount is not counted: $1,250.50
      for (const d of ['1', '2', '5', '0', '5', '0'])
        await sheet.getByRole('button', { name: d, exact: true }).click();
      await expect(sheet.getByTestId('expense-amount')).toHaveText('$1,250.50');
      const start = Date.now();
      let taps = 0;
      const tap = async (l: ReturnType<Page['locator']>) => {
        await l.click();
        taps += 1;
      };
      await tap(sheet.getByRole('group', { name: 'Categoría' }).getByRole('button').first());
      await tap(sheet.getByRole('button', { name: 'Efectivo' }));
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/gastos-sheet-${name}.png` });
      await tap(sheet.getByRole('button', { name: 'Guardar' }));
      const body = (await posted).postDataJSON() as Record<string, unknown>;
      await expect(page.getByText('Gasto guardado')).toBeVisible();
      const seconds = (Date.now() - start) / 1000;
      console.log(`TAPS after the amount: ${String(taps)}; seconds: ${seconds.toFixed(1)}`);
      expect(taps).toBeLessThanOrEqual(6);
      expect(seconds).toBeLessThan(20);

      expect(body).toMatchObject({ amount: 125050, payment_method: 'cash' });
      expect(Number.isInteger(body.amount)).toBe(true);
      expect(body).not.toHaveProperty('business_date');
      await expect(sheet).toBeHidden();
      const first = page
        .getByRole('list', { name: 'Gastos de este mes' })
        .getByRole('listitem')
        .first();
      await expect(first).toContainText('$1,250.50');
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/gastos-guardado-${name}.png` });
    });

    test('is axe clean, with the sheet open too', async ({ page }) => {
      await openExpenses(page);
      let results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
      await page.getByRole('button', { name: /Nuevo gasto/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Nuevo gasto' });
      await expect(sheet).toBeVisible();
      // axe reads colours, so let the sheet finish sliding in first
      await sheet.evaluate((d) => Promise.all(d.getAnimations().map((a) => a.finished)));
      results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    });
  });
}

test('a manager does not even see Finanzas, so no Nuevo gasto (no finance.write)', async ({
  page,
}) => {
  await signInDemo(page, 'gerente');
  await expect(navigation(page).getByRole('button', { name: 'Finanzas', exact: true })).toHaveCount(
    0,
  );
});

test('a 409 on the same key closes the sheet and says it was already saved', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExpenses(page);
  await page.route('**/v1/finance/expenses', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'idempotency_conflict', message: 'x', message_es: 'Ya existe.' },
          }),
        })
      : route.continue(),
  );
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Nuevo gasto' });
  await sheet.getByRole('button', { name: '5', exact: true }).click();
  await sheet.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
  await sheet.getByRole('button', { name: 'Tarjeta' }).click();
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet).toBeHidden();
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Este gasto ya se había guardado' }),
  ).toBeVisible();
});

test('a refused save keeps the sheet and says why', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExpenses(page);
  await page.route('**/v1/finance/expenses', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'validation_failed',
              message: 'x',
              message_es: 'La categoría ya no existe.',
            },
          }),
        })
      : route.continue(),
  );
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Nuevo gasto' });
  await sheet.getByRole('button', { name: '5', exact: true }).click();
  await sheet.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
  await sheet.getByRole('button', { name: 'Tarjeta' }).click();
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet.getByRole('alert')).toContainText('La categoría ya no existe.');
  await expect(sheet.getByTestId('expense-amount')).toHaveText('$0.05');
});
