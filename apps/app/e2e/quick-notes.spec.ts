import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { withLocationLock } from './locationLock';

/**
 * #1201: the quick notes are the location's own (contract v0.61.0). The owner sets them; the note
 * sheet shows them as one-tap chips, and the chip that is tapped adds the dish with that note:
 * "Nota", the chip, two taps. A location with none of its own shows the app's starter list.
 *
 * The mock has one location that every spec shares, so the notes it is given here keep the
 * starter five (other specs tap "Sin cebolla") and add one nobody else uses, the test holds the
 * location lock (`locationLock.ts`: Chromium and Firefox run at once) and the location is put back
 * when the test ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const STARTERS = ['Sin cebolla', 'Sin cilantro', 'Sin salsa', 'Bien dorado', 'Empacar'];

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setNotes(page: Page, url: string, notes: string[]) {
  const done = await page.request.patch(url, { headers: OWNER, data: { quick_notes: notes } });
  expect(done.ok()).toBe(true);
}

/** A plain dish no other run uses: no required group, so a chip adds it. */
async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Llano ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 5000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function openNoteSheet(page: Page) {
  const label = await giveOwnTable(page);
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await expect(menu.getByRole('button', { name: new RegExp(dish) })).toBeVisible();
  const first = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: dish }) });
  return { first, dish };
}

test('the location’s own note is a chip, and the chip adds the dish: 2 taps', async ({ page }) => {
  // The test may wait for the other browser's turn on the location before its own 30 s start.
  test.setTimeout(150_000);
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    const mine = `Sin picante ${Math.random().toString(36).slice(2, 6)}`;
    await setNotes(page, url, [...STARTERS, mine]);
    try {
      const { first, dish } = await openNoteSheet(page);
      await first.getByRole('button', { name: 'Nota' }).click(); // tap 1
      const sheet = page.getByRole('dialog', { name: dish });
      // The chips are the location's list: its own notes, not only the app's starter five.
      await expect(sheet.locator('.pos-quick .pos-chip')).toHaveText([...STARTERS, mine]);
      await sheet.getByRole('button', { name: mine }).click(); // tap 2
      await expect(sheet).toBeHidden();
      const ticket = page.getByRole('region', { name: 'Pedido', exact: true });
      await expect(ticket.locator('.pos-tline')).toHaveCount(1);
      await expect(ticket).toContainText(mine);
    } finally {
      await setNotes(page, url, []);
    }
  });
});
