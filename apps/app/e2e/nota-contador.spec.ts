import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, orderOpened, pairByLink } from './helpers';

/**
 * TM-2271 "nota-contador" (ERMO's choice): a dish note that is full never stops silently. 120
 * characters are typed into the note of a dish on a table with its own note: the counter shows,
 * the field says "Nota llena", one tap moves the rest after the table note's text, and "Agregar"
 * adds the dish with its first 80 characters. The test has its own table and dish and removes
 * the dish after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<{ id: string; name: string }> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Cerveza');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4500 },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

test('120 typed characters: the counter, "Nota llena", one tap to the table note', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const table = await giveOwnTable(page);
  const dish = await makeDish(page);
  try {
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
      })
      .click();
    await orderOpened(page);

    // The table already has a note: the move must keep it whole.
    const chip = page.getByTestId('table-note-chip');
    await chip.click();
    const tableSheet = page.getByRole('dialog', { name: 'Nota de la mesa' });
    await tableSheet.getByRole('button', { name: 'Silla para bebé' }).click();
    await expect(tableSheet).toBeHidden();
    await expect(chip).toHaveText('Silla para bebé');

    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
    const tile = page.locator('.pos-tile', {
      has: page.locator('.pos-item', { hasText: dish.name }),
    });
    await tile.getByRole('button', { name: 'Nota' }).click();
    const sheet = page.getByRole('dialog', { name: dish.name });
    const field = sheet.getByPlaceholder('Otra indicación');

    // 100 pasted, then 20 typed: 120 in all. Below 60 no counter.
    const first = 'a'.repeat(50);
    await field.fill(first);
    await expect(sheet.locator('.pos-note-count')).toHaveCount(0);
    const rest = `${'b'.repeat(30)}${'c'.repeat(20)}${'d'.repeat(20)}`;
    await field.fill(`${first}${rest}`);
    await expect(sheet.locator('.pos-note-count')).toHaveText('80/80');
    const full = sheet.locator('.pos-note-full');
    await expect(full).toHaveText('Nota llena · sigue en nota de mesa');
    await expect(full).toBeVisible();
    await field.click();
    await field.press('End');
    await field.pressSequentially('e'.repeat(20));
    await expect(field).toHaveValue(`${first}${rest}`.slice(0, 80));

    // "Agregar" does not add while the rest waits: nothing is lost.
    await field.press('Enter');
    await expect(sheet).toBeVisible();
    await expect(full).toBeVisible();
    // Nor does a first close throw it away: Escape takes the waiter to the "Nota llena" tap.
    await page.keyboard.press('Escape');
    await expect(sheet).toBeVisible();
    await expect(full).toBeFocused();

    await full.click();
    await expect(sheet.getByText('Pasó a la nota de mesa')).toBeVisible();
    await expect(full).toBeHidden();
    // The table note holds its old text and then the rest (40 = 120 - 80, plus the 20 typed).
    const overflow = `${first}${rest}`.slice(80) + 'e'.repeat(20);
    await expect(chip).toHaveText(`Silla para bebé, ${overflow}`);

    // Text that waits again is guarded again: the first Escape keeps the sheet, the tap moves it.
    await field.click();
    await field.press('End');
    await field.pressSequentially('z');
    await expect(full).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeVisible();
    await full.click();
    await expect(chip).toHaveText(`Silla para bebé, ${overflow}, z`);

    await sheet.locator('button[type="submit"]').click();
    await expect(sheet).toBeHidden();
    const order = page.getByRole('region', { name: 'Pedido', exact: true });
    await expect(order).toContainText(`${first}${rest}`.slice(0, 80));
  } finally {
    await page.request
      .patch(`/v1/menu/items/${dish.id}`, {
        headers: OWNER,
        data: { is_active: false },
        timeout: 5_000,
      })
      .catch(() => undefined);
  }
});
