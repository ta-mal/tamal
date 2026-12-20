import { expect, type Page, test } from '@playwright/test';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  typePin,
} from './helpers';

/**
 * Closing a check and printing (#174), against the mock API: the bill before paying, the close
 * on the last payment (the table is free again), the receipt, and a printer that fails without
 * undoing the close. Sales stay on the tablet (`keepSalesOnTablet`), each test pairs its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/** What the native shell does: records every document and can be told to fail. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      printed: string[];
      blocks: string[];
      printerDown: string | null;
      tamalPrinter: unknown;
    };
    w.printed = [];
    w.blocks = [];
    w.printerDown = null;
    w.tamalPrinter = {
      print: (job: { document?: string; ticket: { title: string; blocks: unknown[] } }) => {
        if (w.printerDown !== null) return Promise.resolve({ ok: false, reason: w.printerDown });
        w.printed.push(`${job.document ?? 'station'}|${job.ticket.title}`);
        if (job.document === 'bill') w.blocks.push(JSON.stringify(job.ticket.blocks));
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);
/** #1131: "Cuenta" opens the bill on screen; the waiter is done with it when she taps Listo. */
const billSheet = (page: Page) => page.getByRole('dialog', { name: 'Cuenta', exact: true });
/** #1214: these dishes are not sent, so Cuenta asks first; the bill is shown unsent. */
const openBill = async (page: Page) => {
  await page.getByRole('button', { name: 'Cuenta', exact: true }).click();
  await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
};
const closeBill = (page: Page) => billSheet(page).getByRole('button', { name: 'Listo' }).click();
const unplug = (page: Page, reason: string | null) =>
  page.evaluate((r) => {
    (window as unknown as { printerDown: string | null }).printerDown = r;
  }, reason);

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function sit(
  page: Page,
  name: string,
  price: number,
  second?: { name: string; price: number },
  /** #1073: the pre-check pushes the order before it asks for a link: let this one reach the mock. */
  pushSales = false,
): Promise<string> {
  const own = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const dishes = [{ name, price }, ...(second === undefined ? [] : [second])];
  for (const dish of dishes) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish.name, category_id: first.id, price: dish.price },
    });
    expect(made.ok()).toBe(true);
  }
  await plugPrinter(page);
  if (!pushSales) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, own).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  for (const dish of dishes) {
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
    await menu.getByRole('button', { name: new RegExp(dish.name) }).click();
  }
  const total = dishes.reduce((sum, dish) => sum + dish.price, 0);
  await expect(page.getByTestId('order-total')).toHaveText(
    `$${(total / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
  );
  return own;
}

test.describe('close and print the receipt (#174)', () => {
  test('Cuenta prints the bill and leaves the check open; paying closes it and prints the receipt', async ({
    page,
  }) => {
    const own = await sit(page, unique('Arrachera'), 25000);
    await openBill(page);
    await expect(page.getByRole('status').filter({ hasText: 'Cuenta impresa.' })).toBeVisible();
    expect((await printed(page)).filter((p) => p.startsWith('bill|'))).toHaveLength(1);
    // The bill is on the screen too: the total the guest is shown (#1131).
    await expect(billSheet(page).getByTestId('bill-total')).toHaveText('$250.00');
    await expect(billSheet(page).getByTestId('bill-tips')).toContainText('10%: $25.00');
    await closeBill(page);
    // Still open and payable.
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('300');
    await pay.getByRole('button', { name: 'Cobrar $250.00' }).click();

    const notice = page.getByTestId('closed-notice');
    await expect(notice).toContainText('Cuenta cerrada. La mesa quedó libre.');
    await expect(notice).toContainText('Recibo impreso.');
    expect((await printed(page)).filter((p) => p.startsWith('receipt|'))).toHaveLength(1);
    // A counter pays first: the dish nobody sent still goes to its station on close.
    expect((await printed(page)).filter((p) => p.startsWith('station|'))).toHaveLength(1);
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });

  test('Cuenta prints the check’s one-time pay link as a QR, and a short line when the server is down (#905)', async ({
    page,
  }) => {
    const url = 'https://tamal.app/p#q2sVb0mEYp9xK3TzA1cHfQ';
    let asked: string | null = null;
    let down = false;
    await page.route('**/v1/pos/orders/*/checks/*/pay-link', async (route) => {
      asked = route.request().url();
      if (down) {
        await route.fulfill({ status: 503, json: { error: { code: 'unavailable' } } });
        return;
      }
      const [, order = '', check = ''] =
        /orders\/([^/]+)\/checks\/([^/]+)\/pay-link/.exec(asked) ?? [];
      await route.fulfill({
        status: 201,
        json: {
          order_id: order,
          check_id: check,
          url,
          amount: 25000,
          created_at: '2026-12-17T14:00:00Z',
          expires_at: '2026-12-17T17:00:00Z',
        },
      });
    });
    await sit(page, unique('Pozole'), 25000, undefined, true);
    const blocks = () => page.evaluate(() => (window as unknown as { blocks: string[] }).blocks);
    await openBill(page);
    await expect(page.getByRole('status').filter({ hasText: 'Cuenta impresa.' })).toBeVisible();
    expect(asked).toMatch(/\/v1\/pos\/orders\/[^/]+\/checks\/[^/]+\/pay-link$/);
    const [first = ''] = await blocks();
    expect(first).toContain(`{"type":"qr","data":"${url}"}`);
    expect(first).toContain('Escanea para pagar');
    expect(first).toContain('tamal.app');
    await closeBill(page);
    // The server is down: the bill still prints, with one short line instead of the QR.
    down = true;
    await openBill(page);
    await expect.poll(async () => (await blocks()).length).toBe(2);
    const second = (await blocks())[1] ?? '';
    expect(second).not.toContain('"type":"qr"');
    expect(second).toContain('Sin QR por ahora: pide a tu mesero que te cobre.');
    await closeBill(page);
    // Nothing of the link stays on the tablet's page storage.
    const stored = await page.evaluate(() =>
      JSON.stringify(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
    );
    expect(stored).not.toContain('q2sVb0mEYp9xK3TzA1cHfQ');
  });

  test('a part payment does not close the check', async ({ page }) => {
    await sit(page, unique('Chuleta'), 30000);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Monto a cobrar').fill('100');
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $200.00');
    await expect(page.getByTestId('closed-notice')).toHaveCount(0);
    expect((await printed(page)).filter((p) => p.startsWith('receipt|'))).toHaveLength(0);
  });

  test('a printer that fails says so, keeps the check closed, and a retry prints it', async ({
    page,
  }) => {
    const own = await sit(page, unique('Suadero'), 18000);
    await unplug(page, 'paper_out');
    await openBill(page);
    // #1131: the bill is on the screen anyway, with the reason no paper came out.
    await expect(billSheet(page).getByTestId('bill-total')).toHaveText('$180.00');
    await expect(
      billSheet(page).getByRole('alert').filter({ hasText: 'No se imprimió la cuenta' }),
    ).toContainText('se acabó el papel.');
    await closeBill(page);
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('180');
    await pay.getByRole('button', { name: 'Cobrar $180.00' }).click();

    const notice = page.getByTestId('closed-notice');
    await expect(notice).toContainText('Cuenta cerrada');
    await expect(notice.getByRole('alert').filter({ hasText: 'No salió el recibo' })).toContainText(
      'No salió el recibo: se acabó el papel. La cuenta ya está cerrada y el cobro quedó guardado.',
    );
    await unplug(page, null);
    await notice.getByRole('button', { name: 'Intentar otra vez' }).click();
    await expect(notice).toContainText('Recibo impreso.');
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });

  test('voiding the last unpaid dish after a part payment closes the check and prints the receipt', async ({
    page,
  }) => {
    const second = unique('Tripa');
    const own = await sit(page, unique('Gaonera'), 10000, { name: second, price: 20000 });
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await backToTable(page);
    await expect(page.getByText('Todo enviado')).toBeVisible();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Monto a cobrar').fill('100');
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $200.00');
    await page.getByRole('button', { name: 'Listo' }).click();

    await page.locator('.pos-tline-main', { hasText: second }).click();
    await page.getByRole('button', { name: `Anular ${second}` }).click();
    const sheet = page.getByRole('dialog', { name: /^Anular / });
    await sheet.getByRole('radio', { name: 'Se capturó mal' }).click();
    await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
    await sheet.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');

    const notice = page.getByTestId('closed-notice');
    await expect(notice).toContainText('Cuenta cerrada. La mesa quedó libre.');
    await expect(notice).toContainText('Recibo impreso.');
    expect((await printed(page)).filter((p) => p.startsWith('receipt|'))).toHaveLength(1);
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });

  test('a person without pos.pay who closes the order still sends the kitchen and prints no receipt (#727)', async ({
    page,
  }) => {
    const first = unique('Sope');
    const second = unique('Pozole');
    const third = unique('Flautas');
    const own = await sit(page, first, 10000, { name: second, price: 20000 });
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await backToTable(page);
    await expect(page.getByText('Todo enviado')).toBeVisible();
    // A third dish nobody has sent yet.
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (category === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: third, category_id: category.id, price: 30000 },
    });
    expect(made.ok()).toBe(true);
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(third);
    await menu.getByRole('button', { name: new RegExp(third) }).click();
    // The dish lands a moment after the tap, and the ticket grows under the "Cobrar" button (it
    // moved 184 px in Firefox): a click made before that loses its mouse-up and opens nothing.
    await expect(page.getByTestId('order-total')).toHaveText('$600.00');
    // The cashier part-pays $400.00 of $600.00.
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Monto a cobrar').fill('400');
    await pay.getByLabel('Recibido').fill('400');
    await pay.getByRole('button', { name: 'Cobrar $400.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $200.00');
    await page.getByRole('button', { name: 'Listo' }).click();
    const stationsBefore = (await printed(page)).filter((p) => p.startsWith('station|')).length;

    // A waiter, who has no pos.pay, has the sent $200.00 dish voided: that closes the order.
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await enter(page, 'Ana', '3333');
    await table(page, own).click();
    // A tablet shows the buttons of the selected line only (#1191): tap the dish first.
    await page.locator('.pos-tline-main', { hasText: second }).click();
    await page.getByRole('button', { name: `Anular ${second}` }).click();
    const sheet = page.getByRole('dialog', { name: /^Anular / });
    await sheet.getByRole('radio', { name: 'Se capturó mal' }).click();
    await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
    await sheet.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');

    const notice = page.getByTestId('closed-notice');
    await expect(notice).toContainText('Cuenta cerrada. La mesa quedó libre.');
    // The kitchen still got the third dish, and (#1036) a cancellation ticket for the voided sent
    // dish: two station documents. Nobody printed a receipt or offers to.
    await expect
      .poll(async () => (await printed(page)).filter((p) => p.startsWith('station|')).length)
      .toBe(stationsBefore + 2);
    expect((await printed(page)).filter((p) => p.startsWith('receipt|'))).toHaveLength(0);
    await expect(notice).not.toContainText(/recibo/i);
    await expect(notice.getByRole('button', { name: 'Intentar otra vez' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });

  test('with no printer connected the close still stands', async ({ page }) => {
    const own = await sit(page, unique('Pastor'), 9000);
    await page.evaluate(() => {
      delete (window as unknown as { tamalPrinter?: unknown }).tamalPrinter;
    });
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('90');
    await pay.getByRole('button', { name: 'Cobrar $90.00' }).click();
    await expect(
      page
        .getByTestId('closed-notice')
        .getByRole('alert')
        .filter({ hasText: 'No salió el recibo' }),
    ).toContainText('esta tablet no tiene una impresora conectada.');
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(table(page, own)).toContainText('Libre');
  });
});
