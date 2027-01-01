import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #2255 (waiter loop r150): on a tablet a closed bill paid in several parts has a tall right
 * column; its header (back arrow, table, folio) was stretched over that height and centred, so
 * it sat mid-page (half cut off at 1024x768) and "Reimprimir recibo" was a long scroll down.
 * The header stays at the top while the bill scrolls and "Reimprimir recibo" stays in view.
 * The test makes its own dish, tablet and bill (a takeout, paid in 4 parts).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** A $100.00 takeout paid in four cash parts of $25.00 and closed; gives its folio. */
async function paidInFourParts(page: Page): Promise<string> {
  // four dishes of $25.00, so the bill's column is taller than the screen with its 4 payments
  const dishes = [1, 2, 3, 4].map((n) => unique(`Tacos ${String(n)}`));
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  for (const name of dishes) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 2500 },
    });
    expect(made.ok()).toBe(true);
  }
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
  for (const name of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$100.00');
  const head = page.locator('.pos-order-head .pos-folio');
  await expect(head).toHaveText(/\S/);
  const folio = ((await head.textContent()) ?? '').trim();
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  for (let part = 1; part <= 4; part += 1) {
    if (part > 1) await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByLabel('Monto a cobrar').fill('25');
    await pay.getByRole('radio', { name: 'Efectivo' }).check();
    await pay.getByLabel('Recibido').fill('25');
    await pay.getByRole('button', { name: /^Cobrar \$25\.00/ }).click();
    if (part < 4)
      await expect(page.getByTestId('pay-left')).toHaveText(
        `Falta cobrar $${String(100 - 25 * part)}.00`,
      );
  }
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await page.getByRole('button', { name: 'Listo' }).click();
  await floorDrawn(page);
  await handOutPaid(page, folio);
  return folio;
}

const SIZES = [
  { name: 'tablet 1024x768', width: 1024, height: 768 },
  { name: 'tablet 1280x800', width: 1280, height: 800 },
];

for (const size of SIZES) {
  test(`${size.name}: a closed bill paid in 4 parts keeps its header on top and Reimprimir recibo in view`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const folio = await paidInFourParts(page);
    await page.setViewportSize({ width: size.width, height: size.height });
    const card = page.getByTestId('closed-checks').locator('.pos-card', {
      has: page.locator('.pos-folio', { hasText: new RegExp(`^${folio}$`) }),
    });
    await expect(card).toHaveCount(1);
    await card.click();
    const account = page.getByTestId('closed-account');
    await expect(account.getByTestId('closed-total')).toHaveText('$100.00');
    await expect(account.getByTestId('payment-line')).toHaveCount(4);

    const header = page.locator('.pos-order-head');
    const panel = page.locator('main.panel');
    const back = header.locator('.pos-back-button');
    const reprint = account.getByRole('button', { name: 'Reimprimir recibo' });

    // `room`: how far under the panel's top edge the header may sit (as it opens, the connection
    // chips are above it; scrolled, it sticks to the edge)
    const checkTop = async (room: number) => {
      const top = (await panel.boundingBox())?.y ?? 0;
      const at = await header.boundingBox();
      if (at === null) throw new Error('The closed bill has no header.');
      // at the top of the screen, not stretched over the bill, and whole inside the screen
      expect(at.y - top).toBeLessThan(room);
      expect(at.height).toBeLessThan(120);
      expect(at.y + at.height).toBeLessThanOrEqual(size.height);
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(header.locator('.pos-folio')).toBeInViewport({ ratio: 1 });
    };

    // as it opens: the header on top, "Reimprimir recibo" in view with no scrolling
    await checkTop(100);
    await expect(reprint).toBeInViewport({ ratio: 1 });
    // the bill is taller than the screen (else the test proves nothing)
    expect(await panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

    // and still so after reading the bill to its last line
    await panel.evaluate((el) => {
      el.scrollTo(0, el.scrollHeight);
    });
    await checkTop(20);
    await expect(reprint).toBeInViewport({ ratio: 1 });
    await panel.evaluate((el) => {
      el.scrollTo(0, 0);
    });
    await checkTop(100);
    await expect(reprint).toBeInViewport({ ratio: 1 });
  });
}
