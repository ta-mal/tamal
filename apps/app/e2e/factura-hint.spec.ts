import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1558, #1904: a guest asks for a factura: the Cuenta sheet and the Cobrado sheet offer the
 * button "Pide factura" (it was a hint line). It never pushes "Listo" off a small screen.
 * The mock is shared and never reset: the dish has its own name and the test its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const SIZES = [
  { name: '320x640', width: 320, height: 640 },
  { name: '360x640', width: 360, height: 640 },
  { name: '390x844', width: 390, height: 844 },
  { name: '1280x800', width: 1280, height: 800 },
];

/** The dish the running test made; workers run one test at a time, so one slot is enough. */
let madeItemId: string | null = null;

/** A sent $210.00 check on a table of its own, the order open on screen. */
async function openOrder(page: Page): Promise<void> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  madeItemId = ((await made.json()) as { id: string }).id;
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  const tile = page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
  await tile.click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(tile).toContainText('$210.00');
  await tile.click();
}

async function inView(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  const size = page.viewportSize();
  if (box === null || size === null) throw new Error(`${selector} is not on the page.`);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height + 0.5);
}

test.describe('the "Pide factura" button (#1904)', () => {
  test.afterEach(async ({ page }) => {
    // The mock is shared: the dish this test added goes with it.
    if (madeItemId !== null) {
      await page.request.delete(`/v1/menu/items/${madeItemId}`, { headers: OWNER });
      madeItemId = null;
    }
  });

  for (const size of SIZES) {
    test(`Cuenta offers "Pide factura", "Listo" in view at ${size.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await openOrder(page);
      await page.getByRole('button', { name: 'Cuenta', exact: true }).click();
      const bill = page.getByRole('dialog', { name: 'Cuenta' });
      await expect(bill.getByTestId('bill-total')).toHaveText('$210.00');
      await expect(bill.getByTestId('factura-ask')).toHaveText('Pide factura');
      await expect(bill.getByRole('button', { name: 'Listo', exact: true })).toBeInViewport();
      await expect(bill.getByTestId('factura-ask')).toBeInViewport({ ratio: 1 });
      // The pinned block keeps room for the bill's own lines: the first one is still in view.
      await expect(bill.locator('.pos-bill-lines li').first()).toBeInViewport({ ratio: 1 });
    });

    test(`Cobrado offers "Pide factura", "Listo" in view at ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await openOrder(page);
      await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('button', { name: '$300.00', exact: true }).click();
      await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $90.00');
      const done = page.getByRole('dialog', { name: 'Cobrado' });
      await expect(done.getByTestId('factura-ask')).toHaveText('Pide factura');
      await expect(done.getByRole('button', { name: 'Listo', exact: true })).toBeInViewport();
      await inView(page, '[data-testid="factura-ask"]');
    });
  }
});
