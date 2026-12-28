import { expect, type Page, test } from './base';
import { enter, openPay, orderOpened, pairByLink, tapDish, unfold } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1888 (proposed, recommended default, waiter loop r64): Mariana rings up a Rappi order at the
 * counter. "Nombre (opcional)", the "Rappi" chip, the app's order number and Guardar name it
 * "Rappi 4821"; Cobrar opens on Rappi (an "Otro" payment that says the app, "Lo paga la app. No
 * entra efectivo al cajón."), so one more tap charges it. The drawer expects no cash of it and
 * the corte lists it under "Apps de reparto". The mock is shared and never reset: the dishes and
 * the drawer are this test's own (a tablet of its own), and the dishes are deleted at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

async function dishOfOwn(page: Page, base: string, price: number) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `${base} ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

type Counted = Window & { tamalTaps?: number; tamalCounting?: true };

/** From now on the page counts every click that reaches it, starting at 0. */
async function countTaps(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as Counted;
    w.tamalTaps = 0;
    if (w.tamalCounting === true) return;
    w.tamalCounting = true;
    document.addEventListener(
      'click',
      () => {
        w.tamalTaps = (w.tamalTaps ?? 0) + 1;
      },
      true,
    );
  });
}

const taps = (page: Page) => page.evaluate(() => (window as Counted).tamalTaps ?? 0);

test.describe('a delivery-app order at the counter (#1888)', () => {
  test('Rappi and its number name it, Cobrar opens on Rappi, the corte lists it apart', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const dishes = [await dishOfOwn(page, 'Torta', 9500), await dishOfOwn(page, 'Agua', 7500)];
    try {
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('100');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Venta rápida' })
        .click();
      await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();

      // The name: the chip, the app's number, Guardar (2 taps and the digits), counted by the
      // page itself (every click that reaches the document)
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      const sheet = page.getByRole('dialog', { name: 'Nombre del pedido' });
      await expect(sheet).toBeVisible();
      await countTaps(page);
      await sheet
        .getByRole('group', { name: 'Apps de reparto' })
        .getByRole('button', { name: 'Rappi' })
        .click();
      const number = sheet.getByRole('textbox', { name: 'Número del pedido en Rappi (opcional)' });
      await expect(number).toBeFocused();
      await page.keyboard.type('4821');
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await taps(page)).toBe(2);
      await expect(page.getByRole('heading', { name: 'Rappi 4821 · Venta rápida' })).toBeVisible();

      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      for (const dish of dishes) {
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      }
      await expect(page.getByTestId('order-total')).toHaveText('$170.00');

      // Cobrar opens on Rappi, with nothing to type and no cash received
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await countTaps(page);
      await openPay(page, ticket.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await expect(pay.getByRole('radio', { name: 'Rappi' })).toBeChecked();
      await expect(pay.getByRole('radio', { name: 'Efectivo' })).not.toBeChecked();
      await expect(pay.getByTestId('app-pays')).toHaveText(
        'Lo paga la app. No entra efectivo al cajón.',
      );
      await expect(pay.getByTestId('change-preview')).toHaveCount(0);
      // no tip on what the app pays
      await expect(pay.getByRole('group', { name: 'Propina' })).toHaveCount(0);
      await pay.getByRole('button', { name: 'Cobrar $170.00' }).click();
      const done = page.getByRole('dialog', { name: 'Cobrado' });
      await expect(done).toBeVisible();
      // Charged in 2 taps: Cobrar, Cobrar $170.00
      expect(await taps(page)).toBe(2);
      await done.getByRole('button', { name: 'Listo' }).click();
      // The bill closed: "Listo" is back on Mesas
      await expect(done).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Mesas', level: 2 })).toBeVisible();

      // The corte: the drawer expects only its float; Rappi is under "Apps de reparto"
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const count = page.getByRole('dialog', { name: 'Contar el cajón' });
      await count.getByLabel('Cuántos $100.00').fill('1');
      await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-expected')).toHaveText('$100.00');
      const corte = page.getByTestId('cash-ticket');
      await expect(corte).toContainText(/Otro \(1\)\s+\$170\.00/);
      await expect(corte).toContainText('Apps de reparto (en Otro)');
      await expect(corte).toContainText(/Rappi \(1\)\s+\$170\.00/);
      await expect(corte).not.toContainText(/Efectivo \(\d+\)/);
    } finally {
      for (const dish of dishes)
        await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });

  test('an Otro typed as an app shows no tip, as none is charged; a voucher still has one', async ({
    page,
  }) => {
    const dish = await dishOfOwn(page, 'Elote', 4000);
    try {
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Venta rápida' })
        .click();
      await expect(page.getByRole('heading', { name: 'Venta rápida' })).toBeVisible();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      await expect(page.getByTestId('order-total')).toHaveText('$40.00');
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await openPay(page, ticket.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await expect(pay.getByRole('radio', { name: 'Efectivo' })).toBeChecked();
      await pay.getByRole('radio', { name: 'Otro' }).check();
      const what = pay.getByRole('textbox', { name: 'Qué es (por ejemplo, Vale 123)' });
      await what.fill('Rappi 12');
      await expect(pay.getByRole('group', { name: 'Propina' })).toHaveCount(0);
      await expect(pay.getByRole('button', { name: 'Cobrar $40.00' })).toBeVisible();
      await what.fill('Vale 12');
      await expect(pay.getByRole('group', { name: 'Propina' })).toBeVisible();
    } finally {
      await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });

  test('renamed on another tablet while Cobrar is open: no app, and Otro asks what it was', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(150_000);
    const dish = await dishOfOwn(page, 'Tlayuda', 12000);
    const number = String(Math.floor(Math.random() * 1e6));
    const other = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
    });
    try {
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      const sheet = page.getByRole('dialog', { name: 'Nombre del pedido' });
      await sheet.getByRole('button', { name: 'Uber Eats' }).click();
      await page.keyboard.type(number);
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      await expect(page.getByTestId('order-total')).toHaveText('$120.00');
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await openPay(page, ticket.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await expect(pay.getByRole('radio', { name: 'Uber Eats' })).toBeChecked();

      // Ana, on her own tablet, renames it to a guest's name
      const ana = await other.newPage();
      await pairByLink(ana);
      await enter(ana, 'Ana', '3333');
      const card = ana
        .getByRole('region', { name: 'Sin mesa' })
        .locator('[data-order-id]', { hasText: `Uber Eats ${number}` });
      await expect(card).toHaveCount(1, { timeout: 45_000 });
      await unfold(ana, card);
      await card.click();
      await ana.getByRole('button', { name: 'Seguir pedido' }).click();
      await orderOpened(ana);
      await ana.getByRole('button', { name: 'Cambiar nombre' }).click();
      const anaSheet = ana.getByRole('dialog', { name: 'Nombre del pedido' });
      await anaSheet.getByRole('button', { name: 'Uber Eats', pressed: true }).click();
      await anaSheet.getByRole('textbox', { name: 'Nombre' }).fill(`Lupe ${number}`);
      await anaSheet.getByRole('button', { name: 'Guardar' }).click();
      await expect(
        ana.getByRole('heading', { name: `Lupe ${number} · Para llevar` }),
      ).toBeVisible();

      // Beto's open Cobrar drops the app: a plain Otro whose "Qué es" waits, never Efectivo
      await expect(pay.getByRole('radio', { name: 'Uber Eats' })).toHaveCount(0, {
        timeout: 45_000,
      });
      await expect(pay.getByRole('radio', { name: 'Otro' })).toBeChecked();
      await expect(pay.getByRole('radio', { name: 'Efectivo' })).not.toBeChecked();
      await expect(
        pay.getByRole('textbox', { name: 'Qué es (por ejemplo, Vale 123)' }),
      ).toHaveValue('');
    } finally {
      await other.close();
      await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });
});
