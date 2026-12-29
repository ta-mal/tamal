import { expect, type Page, test } from './base';
import { enter, giveOwnTable, leaveOrder, openPay, pairByLink, tapDish, typePin } from './helpers';
import { closeOwnShift, openOwnShift } from './own-shift';

/**
 * Pay at the table by QR on the waiter's tablet (#880), against the mock API: the guest's side is
 * played by the test through `/v1/guest/*` and `/mock/qr-checkouts/{id}/{outcome}` (the provider).
 * The mock is shared and never reset, so every test makes its own dish, sells on a table of its
 * own (`giveOwnTable`) and lets its sale reach the mock (the guest reads the server's copy).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const WAIT = { timeout: 25_000 };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

interface Guest {
  checkId: string;
  token: string;
}

/** A tablet on the order of a table of its own, with one dish, already on the server. */
async function seated(
  page: Page,
  price: number,
  ownShift = false,
): Promise<{ label: string; guest: Guest }> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category?.id, price },
  });
  expect(made.ok()).toBe(true);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  // TM-2050: a test that takes cash has a drawer of its own, so its cash is in no one else's.
  if (ownShift) await openOwnShift(page);
  await table(page, label).click();
  const pushed = page.waitForRequest(
    (r) => r.url().endsWith('/v1/pos/sync/push') && r.postData()?.includes('"lines"') === true,
  );
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  const sent = (await pushed).postDataJSON() as {
    location_id: string;
    orders: { table_id: string }[];
  };
  const tableId = sent.orders[0]?.table_id;
  const issued = await page.request.post(
    `/v1/locations/${sent.location_id}/tables/${tableId}/pay-token`,
    { headers: OWNER },
  );
  expect(issued.ok()).toBe(true);
  const { token } = (await issued.json()) as { token: string };
  const header = { 'Tamal-Table-Token': token };
  let checkId = '';
  await expect
    .poll(async () => {
      const bill = await page.request.get('/v1/guest/bill', { headers: header });
      const body = (await bill.json()) as { checks?: { id: string }[] };
      checkId = body.checks?.[0]?.id ?? '';
      return checkId;
    }, WAIT)
    .not.toBe('');
  return { label, guest: { checkId, token } };
}

async function startCheckout(page: Page, guest: Guest, tip: number): Promise<string> {
  const started = await page.request.post('/v1/guest/checkouts', {
    headers: { 'Tamal-Table-Token': guest.token, 'Idempotency-Key': unique('k') },
    data: { check_id: guest.checkId, tip },
  });
  expect(started.status()).toBe(201);
  return ((await started.json()) as { checkout: { id: string } }).checkout.id;
}

async function provider(page: Page, checkoutId: string, outcome: string): Promise<void> {
  const settled = await page.request.post(`/mock/qr-checkouts/${checkoutId}/${outcome}`);
  expect(settled.ok()).toBe(true);
}

test.describe('pay at the table by QR (#880)', () => {
  test('a QR payment shows "Pagado por QR", a toast, and the table turns "Pagada · por cerrar"', async ({
    page,
  }) => {
    const { label, guest } = await seated(page, 4000);
    // The live region is on the screen, empty, before any note comes: it is read out when the
    // note is added to it (#908).
    const live = page.getByTestId('qr-live');
    await expect(live).toHaveAttribute('role', 'status');
    await expect(live).toBeEmpty();
    const checkout = await startCheckout(page, guest, 500);
    await expect(live.getByTestId('qr-paying')).toContainText('Pagando por QR…', WAIT);
    await expect(live.getByTestId('qr-paying')).not.toHaveAttribute('role', 'status');
    // In the strips of a tablet the note keeps its own padding (the reopened band's is not its).
    await expect(live.getByTestId('qr-paying')).toHaveCSS('padding-top', '4px');
    await expect(live.getByTestId('qr-paying')).toHaveCSS('padding-bottom', '4px');

    await provider(page, checkout, 'captured');
    // Other tests' tables are on this floor too: their toasts can stand beside this one.
    await expect(page.getByTestId('qr-toast').getByText(`Mesa ${label} pagó por QR`)).toBeVisible(
      WAIT,
    );
    await expect(page.getByRole('region', { name: 'Cobros de la cuenta' })).toContainText(
      'Pagado por QR · $40.00 + propina $5.00',
    );
    await expect(page.getByTestId('qr-paying')).toHaveCount(0);
    await expect(page.getByTestId('qr-settled')).toBeVisible();

    await leaveOrder(page);
    await expect(table(page, label)).toContainText('Pagada · por cerrar');

    // One tap closes it: the server never does.
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cerrar mesa' }).click();
    await expect(page.getByTestId('closed-notice')).toBeVisible();
  });

  test('the cashier is warned before charging a check a guest is paying, and may go on', async ({
    page,
  }) => {
    const { guest } = await seated(page, 4000, true);
    await startCheckout(page, guest, 0);
    await expect(page.getByTestId('qr-paying')).toBeVisible(WAIT);

    await openPay(page, page.getByRole('button', { name: 'Cobrar $40.00' }));
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await expect(sheet.getByTestId('qr-warning')).toContainText(
      'Un cliente está pagando esta cuenta por QR. ¿Cobrar de todos modos?',
    );
    // Warned, not blocked: charging waits for "Cobrar de todos modos", then goes through.
    await sheet.getByRole('button', { name: /^Cobrar \$/ }).click();
    await expect(sheet.getByTestId('qr-warning')).toBeVisible();
    await expect(page.getByTestId('closed-notice')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Cobrar de todos modos' }).click();
    await expect(sheet.getByTestId('qr-warning')).toHaveCount(0);
    await sheet.getByRole('button', { name: /^Cobrar \$/ }).click();
    // Paid in full, but the guest's checkout still holds: the sheet says the table stays open.
    await expect(page.getByTestId('pay-left')).toHaveText(
      'La cuenta está pagada, pero un cliente sigue pagando por QR. La mesa sigue abierta.',
    );
    // The guest may still pay: the table is not closed under them while their checkout holds.
    await expect(page.getByTestId('closed-notice')).toHaveCount(0);
    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.getByTestId('qr-paying')).toBeVisible();
    await expect(page.getByTestId('qr-settled')).toHaveCount(0);
    await leaveOrder(page);
    // $50.00 float + the $40.00 charged in cash
    await closeOwnShift(page, { '$50.00': '1', '$20.00': '2' }, '$90.00');
  });

  test('a manager refunds a QR payment: the PIN is checked, then the reversal comes back', async ({
    page,
  }) => {
    const { guest } = await seated(page, 4000);
    const checkout = await startCheckout(page, guest, 0);
    await provider(page, checkout, 'captured');
    const payments = page.getByRole('region', { name: 'Cobros de la cuenta' });
    await expect(payments).toContainText('Pagado por QR · $40.00', WAIT);
    // A QR payment has no "Revertir": only the server's refund puts the money back.
    await expect(payments.getByRole('button', { name: 'Revertir' })).toHaveCount(0);

    await payments.getByRole('button', { name: 'Reembolsar' }).click();
    const sheet = page.getByRole('dialog', { name: /^Reembolsar / });
    await sheet.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '9999');
    await expect(sheet).toContainText('PIN incorrecto');
    await typePin(page, '1111');

    await expect(sheet).toHaveCount(0);
    await expect(payments).toContainText('Reembolso pedido');
    await expect(payments).toContainText('Revertido: Reembolso por QR. Autorizó Marisol.', WAIT);
    await expect(page.getByTestId('qr-settled')).toHaveCount(0);
  });

  test('a refund the provider refused is shown, the payment stands, and a manager may ask again (#908)', async ({
    page,
  }) => {
    const { guest } = await seated(page, 4000);
    const checkout = await startCheckout(page, guest, 0);
    await provider(page, checkout, 'captured');
    const payments = page.getByRole('region', { name: 'Cobros de la cuenta' });
    await expect(payments).toContainText('Pagado por QR · $40.00', WAIT);
    const note = payments.getByTestId('refund-note');
    // Mounted empty before anything is asked.
    await expect(note).toHaveAttribute('role', 'status');
    await expect(note).toBeEmpty();

    const askRefund = async (text: string | null) => {
      await payments.getByRole('button', { name: 'Reembolsar' }).click();
      const sheet = page.getByRole('dialog', { name: /^Reembolsar / });
      if (text !== null) await sheet.getByLabel('Nota (opcional)').fill(text);
      await sheet.getByRole('radio', { name: 'Marisol' }).click();
      await typePin(page, '1111');
      await expect(sheet).toHaveCount(0);
    };
    // The mock's provider refuses a refund that carries this hidden note.
    await askRefund('mock-provider-refuses');
    await expect(note).toHaveText(
      'El proveedor no aceptó el reembolso. El cobro sigue vigente.',
      WAIT,
    );
    await expect(payments).not.toContainText('Revertido');
    // Asked again, this time the provider confirms and the reversal comes back.
    await askRefund(null);
    await expect(payments).toContainText('Revertido: Reembolso por QR. Autorizó Marisol.', WAIT);
  });
});
