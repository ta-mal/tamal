import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openOrder, pairByLink, tapDish } from './helpers';

/**
 * TM-1793: on a 390 px phone, "Cambiar" on an order line opened the sheet 64 px to the left (its
 * form was 416 px wide), so the title read "abre de res" and "Cantidad" read "idad". At every
 * width from a small phone to a tablet the sheet, its title, every label, chip and option sit
 * inside the window, and nothing in it scrolls sideways. The mock is shared and never reset: own
 * dish, own option group, own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { width: 320, height: 640 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** The element's box lies inside the window, side to side. */
async function inside(page: Page, what: Locator, name: string): Promise<void> {
  const box = await what.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box, `${name} is drawn`).not.toBeNull();
  expect(box?.x ?? -1, `${name} starts inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect((box?.x ?? 0) + (box?.width ?? 0), `${name} ends inside the window`).toBeLessThanOrEqual(
    width + 0.5,
  );
}

for (const size of SIZES) {
  test(`the change sheet of a line fits ${String(size.width)} px`, async ({ page }) => {
    await page.setViewportSize(size);
    const label = await giveOwnTable(page);
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const suffix = Math.random().toString(36).slice(2, 7);
    const group = await page.request.post('/v1/menu/modifier-groups', {
      headers: { ...OWNER, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        name: `Extras ${suffix}`,
        min_select: 0,
        max_select: 2,
        options: [
          { name: 'Queso', price_delta: 1500, sort_order: 1 },
          { name: 'Aguacate', price_delta: 2000, sort_order: 2 },
        ],
      },
    });
    expect(group.ok()).toBe(true);
    const groupId = ((await group.json()) as { id: string }).id;
    const dish = `Alambre de res ${suffix}`;
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 21000, modifier_group_ids: [groupId] },
    });
    expect(made.ok()).toBe(true);
    const itemId = ((await made.json()) as { id: string }).id;
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await table(page, label).click();
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
      await openOrder(page);
      await page.getByRole('button', { name: `Cambiar ${dish}` }).click();
      const sheet = page.getByRole('dialog', { name: new RegExp(dish) });
      await expect(sheet.getByText('Cantidad', { exact: true })).toBeVisible();
      // Nothing inside the sheet is drawn past the window's right edge (names the culprit).
      const past = await sheet.evaluate((el, width) => {
        return [...el.querySelectorAll('*')]
          .filter((n) => {
            if (n.classList.contains('pos-sr')) return false;
            const r = n.getBoundingClientRect();
            return r.right > width + 0.5 || r.left < -0.5 || n.scrollWidth > n.clientWidth + 1;
          })
          .map(
            (n) =>
              `${n.tagName}.${n.className} w${String(Math.round(n.getBoundingClientRect().width))} sw${String(n.scrollWidth)} cw${String(n.clientWidth)}`,
          );
      }, size.width);
      expect(past, 'nothing is drawn outside the window or wider than its box').toEqual([]);
      await inside(page, sheet, 'the sheet');
      await inside(page, sheet.getByRole('heading', { name: new RegExp(dish) }), 'the title');
      const parts = sheet.locator(
        '.pos-label, .pos-opt, .pos-chip, .pos-input, .pos-stepper-row, .pos-sheet-foot .btn',
      );
      const count = await parts.count();
      expect(count).toBeGreaterThan(5);
      for (let i = 0; i < count; i += 1) {
        await inside(page, parts.nth(i), `part ${String(i)} of the sheet`);
      }
      // The form is as wide as the sheet's body, and neither scrolls sideways.
      const wide = await sheet.evaluate((el) => {
        const all = [el, ...el.querySelectorAll('.pos-sheet-body, .pos-item-form')];
        return all.map((n) => n.scrollWidth - n.clientWidth);
      });
      expect(Math.max(...wide), 'the sheet does not scroll sideways').toBeLessThanOrEqual(1);
      const clipped = await sheet
        .locator('.pos-chip, .pos-sheet-foot .btn')
        .evaluateAll((all) =>
          all.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent),
        );
      expect(clipped).toEqual([]);
    } finally {
      await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
      await page.request.delete(`/v1/menu/modifier-groups/${groupId}`, { headers: OWNER });
    }
  });
}
