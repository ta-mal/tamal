import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-2087 (#2087): a tablet held upright (721 to 960 px wide) shows the table's name whole in the
 * order's header once a dish is on the order ("Mesa 12", never "Me…" or "M."), with every button
 * of the bar still 44 px or more and no text under 13 px. Which table it is the one thing a
 * waiter must know before Enviar.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

const SIZES = [
  { width: 800, height: 1280 },
  { width: 768, height: 1024 },
  { width: 834, height: 1194 },
];

async function dishOnOrder(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Agua ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

for (const size of SIZES) {
  test(`${size.width}x${size.height}: the header reads the whole table name with a dish on the order`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    const label = `Q${String(10 + Math.floor(Math.random() * 90))}`;
    await giveOwnTable(page, label);
    const dish = await dishOnOrder(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page
      .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
      .click();
    const title = page.locator('.pos-order-head h2, .pos-order-head h1');
    await expect(title).toHaveText(`Mesa ${label}`);
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    // The order exists once its first dish is saved: the folio and the buttons come in.
    await expect(page.locator('.pos-order-head .pos-transfer-button').first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Pedido', exact: true })).toContainText(dish);

    await expect(title).toHaveText(`Mesa ${label}`);
    await expect(title).toBeVisible();
    const fit = await title.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
      overflowsHead: (() => {
        const head = el.closest('.pos-order-head');
        return head === null ? 0 : head.scrollWidth - head.clientWidth;
      })(),
    }));
    expect(fit.scroll, 'the title is not cut').toBeLessThanOrEqual(fit.client);
    expect(fit.overflowsHead, 'the bar does not run past its edge').toBeLessThanOrEqual(0);

    // Every button of the bar keeps a 44 px tap and a name; no text of the bar is under 13 px.
    const buttons = page.locator('.pos-order-head button');
    const count = await buttons.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i);
      const box = await button.boundingBox();
      if (box === null) continue;
      expect(box.width, `button ${String(i)} is 44 px wide`).toBeGreaterThanOrEqual(44);
      expect(box.height, `button ${String(i)} is 44 px tall`).toBeGreaterThanOrEqual(44);
      const name = await button.evaluate((el) => el.getAttribute('aria-label') ?? el.textContent);
      expect(name.trim().length, `button ${String(i)} has a name`).toBeGreaterThan(0);
    }
    const smallest = await page.locator('.pos-order-head').evaluate((head) =>
      Math.min(
        ...Array.from(head.querySelectorAll<HTMLElement>('*'))
          .filter((el) => {
            const own = Array.from(el.childNodes).some(
              (n) => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').trim() !== '',
            );
            const box = el.getBoundingClientRect();
            return own && box.width > 2 && box.height > 2;
          })
          .map((el) => parseFloat(getComputedStyle(el).fontSize)),
      ),
    );
    expect(smallest, 'no text of the bar is under 13 px').toBeGreaterThanOrEqual(13);
  });
}
