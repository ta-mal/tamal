import { expect, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * The guests tapped while the first dish is still being saved (#1362). The order does not exist
 * until that save ends, so the count is held and written on the order once the screen reads it
 * back; "Volver" in that moment used to leave the screen first and the count was lost (main CI
 * run 51248466490: the tile said "Ana · 1 sin enviar", never "8 pers."). Every click here is made
 * in one browser task, so the save cannot have ended: it needs no slow runner to fail.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

test('guests tapped with the first dish still saving are on the order after "Volver" (#1362)', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  const name = `Agua ${Math.random().toString(36).slice(2, 7)}`;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await expect(menu.getByRole('button', { name: new RegExp(name) })).toBeVisible();

  await page.evaluate(async (dishName) => {
    const click = (what: string, button: Element | null | undefined) => {
      if (!(button instanceof HTMLElement)) throw new Error(`The ${what} is missing.`);
      button.click();
    };
    const face = [...document.querySelectorAll('.pos-item')].find((b) =>
      (b.textContent ?? '').includes(dishName),
    );
    // One frame between taps: the screen has drawn each tap, but the save of the dish (a write in
    // the database's worker) has not ended.
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    click('dish', face);
    await frame();
    click('guests chip', document.querySelector('[aria-label="3 personas"]'));
    await frame();
    click(
      'back button',
      [...document.querySelectorAll('button')].find(
        (b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === 'Volver a las mesas',
      ),
    );
  }, name);
  // The back button was already tapped above: answer the question about the unsent dish if the
  // screen asks it, and wait for Mesas.
  const keep = page.getByRole('button', { name: 'Dejar sin enviar' });
  const back = page.getByRole('button', { name: 'Volver a las mesas' });
  await expect(async () => {
    if (await keep.isVisible()) {
      await keep.click({ timeout: 1_000 });
      return;
    }
    await expect(back).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(
    page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) }),
  ).toContainText('3 pers.');
});
