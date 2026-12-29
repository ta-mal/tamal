import { expect, type Page, test } from './base';
import {
  enter,
  firstDishSaved,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { layoutProblems } from './r7-helpers';
import { navigation } from './shell-helpers';

/**
 * #1883 "Nota de mesa" (proposed, recommended default, waiter loop r62): a note for the whole
 * table. One tap on the bar's chip and one on "Silla para bebé" set it (before the first dish
 * too); the Mesas tile shows it, the kitchen ticket prints it at the top and Cocina shows it
 * above the dishes. Typed text saves too, and "Quitar nota" clears it. Each test has its own table
 * and dish on the shared mock, removes the dish after, and keeps its sales on its tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<{ id: string; name: string }> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('No Cocina in the demo.');
  const name = unique('Sopa');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 5500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

/** What a test adds to the shared menu, it takes off again (best effort: the page may be gone). */
async function removeDish(page: Page, id: string): Promise<void> {
  await page.request
    .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
    .catch(() => undefined);
}

/** A printer that records each kitchen ticket's blocks, as the native shell's driver would. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { tamalPrinter: unknown; jobs: string[] };
    w.jobs = [];
    w.tamalPrinter = {
      print: (job: { ticket: { blocks: unknown } }) => {
        w.jobs.push(JSON.stringify(job.ticket.blocks));
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const jobs = (page: Page) => page.evaluate(() => (window as unknown as { jobs: string[] }).jobs);
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, table: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
  });
const chip = (page: Page) => page.getByTestId('table-note-chip');
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Nota de la mesa' });

async function addDish(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).locator('.pos-tline-main', { hasText: name })).toBeVisible();
}

async function openTable(page: Page, table: string): Promise<void> {
  await tile(page, table).click();
  await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
}

test.describe('"Nota de mesa" (#1883)', () => {
  test.setTimeout(120_000);

  test('a chip sets it in 2 taps: the tile, the top of the kitchen ticket and Cocina show it', async ({
    page,
  }) => {
    const table = await giveOwnTable(page);
    const dish = await makeDish(page);
    try {
      await plugPrinter(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await openTable(page, table);

      // Before the first dish: tap 1 the chip, tap 2 "Silla para bebé". No keyboard, no Guardar.
      await expect(chip(page)).toHaveText('Nota de mesa');
      await chip(page).click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).getByRole('button', { name: 'Silla para bebé' }).click();
      await expect(sheet(page)).toBeHidden();
      await expect(chip(page)).toHaveText('Silla para bebé');

      // The first dish opens the order and the held note goes on it.
      await addDish(page, dish.name);
      await firstDishSaved(page);
      await expect(chip(page)).toHaveText('Silla para bebé');
      await expect(chip(page)).toBeEnabled();

      // A second chip is added after it.
      await chip(page).click();
      await sheet(page).getByRole('button', { name: 'Cumpleaños' }).click();
      await expect(sheet(page)).toBeHidden();
      await expect(chip(page)).toHaveText('Silla para bebé, Cumpleaños');

      // Enviar: the ticket prints the note at the top, under the table, then back to Mesas.
      await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
      await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');
      await expect
        .poll(async () => (await jobs(page)).join('\n'))
        .toContain('NOTA DE MESA: Silla para bebé, Cumpleaños');
      const [printed] = await jobs(page);
      if (printed === undefined) throw new Error('nothing printed');
      expect(printed.indexOf('NOTA DE MESA')).toBeLessThan(printed.indexOf(dish.name));
      expect(printed.indexOf('NOTA DE MESA')).toBeLessThan(printed.indexOf('Folio'));

      // The Mesas tile: a small icon and the note.
      const note = tile(page, table).getByTestId('tile-note');
      await expect(note).toContainText('Silla para bebé, Cumpleaños');
      await expect(note.locator('svg')).toHaveCount(1);

      // Cocina: the note above the dishes of the table's ticket.
      await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(page.getByTestId('cocina')).toBeVisible();
      const cocina = page.getByTestId('cocina-ticket').filter({ hasText: dish.name });
      await expect(cocina.getByTestId('cocina-table-note')).toHaveText(
        'Nota de mesa: Silla para bebé, Cumpleaños',
      );
    } finally {
      await removeDish(page, dish.id);
    }
  });

  for (const size of [
    { width: 390, height: 844 },
    { width: 1024, height: 768 },
  ]) {
    test(`at ${String(size.width)}x${String(size.height)} the chip never cuts the table's name`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      // A fixed label: the name measured is the same width every run (the table is still new).
      const table = await giveOwnTable(page, 'M12345');
      const dish = await makeDish(page);
      try {
        await keepSalesOnTablet(page);
        await pairByLink(page);
        await enter(page, 'Ana', '3333');
        await openTable(page, table);
        // A phone keeps the order's lines in a sheet: wait for the order itself, not its line.
        const menu = page.getByRole('region', { name: 'Menú', exact: true });
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
        // The order exists once its bar has "Cancelar cuenta" (a phone hides the folio).
        await expect(page.locator('.pos-order-head .pos-cancel-button')).toBeVisible();
        await expect(chip(page)).toBeEnabled();
        const title = page.locator('.pos-order-head').getByRole('heading');
        const cut = () =>
          title.evaluate((h) =>
            Math.max(h.scrollWidth - h.clientWidth, h.scrollHeight - h.clientHeight),
          );
        const bar = await page.locator('.pos-order-head').boundingBox();
        // Empty, then set with the longest two chips: the name is whole and the bar one row.
        expect(await cut(), 'the name is not cut (no note)').toBeLessThanOrEqual(1);
        for (const each of ['Silla para bebé', 'Cumpleaños']) {
          await chip(page).click();
          await sheet(page).getByRole('button', { name: each }).click();
          await expect(sheet(page)).toBeHidden();
        }
        await expect(chip(page)).toHaveAttribute(
          'title',
          'Nota de mesa: Silla para bebé, Cumpleaños',
        );
        expect(await cut(), 'the name is not cut (a note)').toBeLessThanOrEqual(1);
        expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
        // #1775's "Alergia" beside it, marked: still the whole name on one row.
        const allergy = page.getByTestId('table-allergy');
        await expect(allergy).toBeEnabled();
        await allergy.click();
        const allergySheet = page.getByRole('dialog', { name: 'Alergia en la mesa' });
        await allergySheet.getByRole('button', { name: 'Cacahuate', exact: true }).click();
        await allergySheet.getByRole('button', { name: 'Marcar alergia' }).click();
        await expect(allergySheet).toBeHidden();
        await expect(allergy).toHaveAttribute('title', /Cacahuate/u);
        expect(await cut(), 'the name is not cut (a note and an allergy)').toBeLessThanOrEqual(1);
        expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
        const after = await page.locator('.pos-order-head').boundingBox();
        expect(after?.height, 'the bar keeps its height').toBeLessThanOrEqual(
          (bar?.height ?? 0) + 1,
        );
      } finally {
        await removeDish(page, dish.id);
      }
    });
  }

  test('typed text saves with Guardar, and "Quitar nota" clears it from the bar and the tile', async ({
    page,
  }) => {
    const table = await giveOwnTable(page);
    const dish = await makeDish(page);
    const typed = unique('Junto a la ventana');
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await openTable(page, table);
      await addDish(page, dish.name);
      await firstDishSaved(page);

      await chip(page).click();
      await sheet(page).getByRole('textbox', { name: 'Nota' }).fill(typed);
      await sheet(page).getByRole('button', { name: 'Guardar' }).click();
      await expect(sheet(page)).toBeHidden();
      await expect(chip(page)).toHaveText(typed);

      await leaveOrder(page);
      await expect(tile(page, table).getByTestId('tile-note')).toContainText(typed);

      await openTable(page, table);
      await orderOpened(page);
      await expect(chip(page)).toHaveText(typed);
      await chip(page).click();
      await sheet(page).getByRole('button', { name: 'Quitar nota' }).click();
      await expect(sheet(page)).toBeHidden();
      await expect(chip(page)).toHaveText('Nota de mesa');

      await leaveOrder(page);
      await expect(tile(page, table).locator('.pos-table-label')).toBeVisible();
      await expect(tile(page, table).getByTestId('tile-note')).toHaveCount(0);
    } finally {
      await removeDish(page, dish.id);
    }
  });
});
