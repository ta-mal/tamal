import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-2272 (design 08 section 5.8): each sent round's header has a ⋯ with "Reimprimir comanda",
 * a copy of that round's ticket only. It never touches the bill and never sends anything again.
 * The mock is shared and never reset: the dishes here have names of their own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<void> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { ticket: { copy?: boolean; blocks: unknown[] } }) => {
        const kind = job.ticket.copy === true ? 'COPY' : 'NEW';
        w.printed.push(`${kind}|${JSON.stringify(job.ticket.blocks)}`);
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function tapFace(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

test('Reimprimir comanda on round 1 copies its dishes only and leaves the bill alone', async ({
  page,
}) => {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (category === undefined || kitchen === undefined) throw new Error('The demo has no menu.');
  const names = { uno: unique('Pozolito'), dos: unique('Cecina') };
  for (const name of Object.values(names)) {
    await post(page, '/menu/items', {
      name,
      category_id: category.id,
      price: 4500,
      station_id: kitchen.id,
    });
  }
  const label = await giveOwnTable(page);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

  // Round 1, then round 2.
  await tapFace(page, names.uno);
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await tapFace(page, names.dos);
  await tapFace(page, names.dos);
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
  await backToTable(page);
  await openOrder(page);
  await expect(ticket(page).getByTestId('round-head')).toHaveCount(2);
  const total = await ticket(page).getByTestId('order-total').innerText();
  const before = (await printed(page)).length;

  // Round 1's header: ⋯, then Reimprimir comanda (2 taps).
  await ticket(page).getByTestId('round-head').first().getByTestId('round-menu').click();
  await ticket(page).getByTestId('round-head').first().getByTestId('round-reprint').click();

  await expect.poll(async () => (await printed(page)).length).toBe(before + 1);
  const copy = (await printed(page)).at(-1) ?? '';
  expect(copy.startsWith('COPY|')).toBe(true);
  expect(copy).toContain(names.uno);
  expect(copy).not.toContain(names.dos);
  // The bill and the lines are as they were: nothing added, nothing sent again.
  await expect(ticket(page).getByTestId('order-total')).toHaveText(total);
  await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(2);
  await expect(ticket(page).locator('.pos-tline:not(.is-sent)')).toHaveCount(0);
  expect((await printed(page)).length).toBe(before + 1);
});
