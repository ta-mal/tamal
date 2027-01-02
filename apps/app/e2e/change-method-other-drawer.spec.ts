import type { Browser, BrowserContext, Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  closedCheck,
  enter,
  floorDrawn,
  handOutPaid,
  openPay,
  pairByLink,
  syncSettled,
  tapDish,
  typePin,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2340 (proposed, recommended default, blind loop r174): a closed bill paid in cash at
 * Beto's drawer (tablet A). On tablet B, which has a drawer of its own (Marisol's), "Cambiar forma
 * de pago" says at once where the cash went ("Se cobró en la caja de Beto. Cámbialo desde esa
 * caja.") and offers "Reabrir cuenta" and "Cerrar": no method chips, no PIN pad. On A, the
 * drawer that took the money, the change still works. Two browser contexts, a drawer and a dish
 * of the test's own (a takeout: no table of the shared mock); the dish is deleted and both
 * drawers are closed at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });

async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  who: { name: string; pin: string },
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  return { page, context };
}

async function openDrawer(page: Page): Promise<void> {
  await cajaTab(page).click();
  await page.getByLabel('Fondo de caja').fill('1000');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
}

async function closeDrawer(page: Page): Promise<void> {
  await cajaTab(page).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
  // the shared demo floor may hold another test's open table: the shift closes anyway
  const anyway = page.getByRole('button', { name: 'Cerrar de todos modos' });
  await expect(counting.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(counting).toBeVisible();
  await counting.getByLabel('Cuántos $500.00').fill('2');
  await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
  await expect(page.getByTestId('result-difference')).toBeVisible();
}

test.describe('Cambiar forma de pago from another drawer (TM-2340)', () => {
  test('tablet B is told which caja took the cash and can reopen; tablet A still changes it', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(300_000);
    const admin = await browser.newContext({ ...(baseURL === undefined ? {} : { baseURL }) });
    const adminPage = await admin.newPage();
    const dish = unique('Enchiladas');
    const ids = [await makeDish(adminPage, dish, 4500)];
    const opened: BrowserContext[] = [admin];
    try {
      const a = await tablet(browser, baseURL, { name: 'Beto', pin: '2222' });
      opened.push(a.context);
      const pageA = a.page;
      await openDrawer(pageA);

      // Beto rings one dish and charges $45.00 in cash
      await navigation(pageA).getByRole('button', { name: 'Mesas' }).click();
      await pageA.locator('.pos-new', { hasText: 'Para llevar' }).click();
      await menu(pageA).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(pageA).getByRole('button', { name: new RegExp(dish) }));
      await expect(pageA.getByTestId('order-total')).toHaveText('$45.00');
      const head = pageA.locator('.pos-order-head .pos-folio');
      await expect(head).toHaveText(/\S/);
      const folio = ((await head.textContent()) ?? '').trim();
      await openPay(pageA, pageA.getByRole('button', { name: /^Cobrar/ }));
      const pay = pageA.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('radio', { name: 'Efectivo' }).check();
      await pay.getByLabel('Recibido').fill('45');
      await pay.getByRole('button', { name: 'Cobrar $45.00' }).click();
      await expect(pageA.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
      await pageA.getByRole('button', { name: 'Listo' }).click();
      await floorDrawn(pageA);
      await handOutPaid(pageA, folio);
      await expect(syncSettled(pageA)).toBeVisible();

      // tablet B: Marisol, with a drawer of her own
      const b = await tablet(browser, baseURL, { name: 'Marisol', pin: '1111' });
      opened.push(b.context);
      const pageB = b.page;
      await openDrawer(pageB);
      await navigation(pageB).getByRole('button', { name: 'Mesas' }).click();
      await floorDrawn(pageB);
      // the bill and Beto's drawer reach B with its next pull
      await expect(closedCheck(pageB, folio)).toBeVisible({ timeout: 60_000 });
      await closedCheck(pageB, folio).click();
      const closedB = pageB.getByTestId('closed-account');
      await closedB.getByRole('button', { name: /^Efectivo \$45\.00.*ver acciones$/ }).click();
      await closedB.getByTestId('change-method-button').click();

      const sheetB = pageB.getByRole('dialog', { name: /^Cambiar forma de pago de Efectivo/ });
      await expect(sheetB.getByTestId('change-other-drawer')).toHaveText(
        'Se cobró en la caja de Beto. Cámbialo desde esa caja.',
        { timeout: 30_000 },
      );
      await expect(sheetB.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
      await expect(sheetB.getByTestId('change-method-close')).toHaveText('Cerrar');
      // no dead chips and no PIN pad
      await expect(sheetB.getByRole('radio')).toHaveCount(0);
      await expect(sheetB.locator('.pin-key')).toHaveCount(0);
      // "Reabrir cuenta" is the existing flow, its manager PIN unchanged
      await sheetB.getByRole('button', { name: 'Reabrir cuenta' }).click();
      const reopenB = pageB.getByRole('dialog', { name: `Reabrir la cuenta ${folio}` });
      await expect(reopenB).toBeVisible();
      await expect(sheetB).toHaveCount(0);
      await reopenB.getByRole('button', { name: 'Cerrar' }).first().click();
      await expect(reopenB).toHaveCount(0);

      // tablet A took the money: the same change works there
      await closedCheck(pageA, folio).click();
      const closedA = pageA.getByTestId('closed-account');
      const line: Locator = closedA.getByRole('button', {
        name: /^Efectivo \$45\.00.*ver acciones$/,
      });
      await line.click();
      await closedA.getByTestId('change-method-button').click();
      const sheetA = pageA.getByRole('dialog', { name: /^Cambiar forma de pago de Efectivo/ });
      await sheetA.getByRole('radio', { name: 'Tarjeta' }).click();
      const marisol = sheetA.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheetA.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(pageA, '1111');
      await expect(pageA.getByTestId('change-method-done')).toContainText(
        'Cobra $45.00 en la terminal de tarjeta.',
      );
      await pageA.getByTestId('change-method-listo').click();
      await expect(closedA.getByTestId('payment-changed-from')).toHaveText('En lugar de Efectivo.');

      await closeDrawer(pageA);
      await closeDrawer(pageB);
    } finally {
      for (const id of ids) {
        await adminPage.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
      }
      for (const context of opened) await context.close();
    }
  });
});
