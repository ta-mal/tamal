import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, openPay, pairByLink, tapDish } from './helpers';

/**
 * #1452: the card terminals a manager makes through the finance API reach the tablet's POS
 * settings (snapshot and pull), so with two of them in use the pay sheet asks "¿En qué terminal
 * cobraste?". The mock is shared and never reset, and a terminal in use would make every card
 * payment of another spec ask too: so the two are made already ended (a past `ends_on`, nobody
 * else's tablet counts them), and only this tablet's own download has the end taken off.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

/** A terminal made through the finance API, already ended. */
async function makeEndedTerminal(page: Page, name: string): Promise<void> {
  const location = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await location.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  const made = await page.request.post('/v1/finance/card-terminals', {
    headers: OWNER,
    data: {
      location_id: first.id,
      name,
      fee_pct: '3.6',
      starts_on: '2020-01-01',
      ends_on: '2020-12-31',
    },
  });
  expect(made.status()).toBe(201);
}

interface Terminal {
  name: string;
  ends_on: string | null;
}
interface Download {
  settings?: { card_terminals?: Terminal[] };
  changes?: { settings?: { card_terminals?: Terminal[] } | null };
}

/** This tablet's downloads take the end off the named terminals; the mock's own answer is kept. */
async function inUseHere(page: Page, names: string[]): Promise<void> {
  await page.route(/\/v1\/pos\/(snapshot|sync\/pull)/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Download;
    const lists = [body.settings?.card_terminals, body.changes?.settings?.card_terminals];
    for (const list of lists) {
      for (const each of list ?? []) if (names.includes(each.name)) each.ends_on = null;
    }
    await route.fulfill({ response, json: body });
  });
}

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`${size.width}x${size.height}: two terminals made in finance make the pay sheet ask which`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    const label = await giveOwnTable(page);
    const dish = unique('Cabrito');
    await makeDish(page, dish, 20000);
    const barra = unique('Barra');
    const caja = unique('Caja');
    await makeEndedTerminal(page, barra);
    await makeEndedTerminal(page, caja);
    await inUseHere(page, [barra, caja]);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
      })
      .click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$200.00');
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
    const ask = sheet.getByTestId('card-terminals');
    await expect(ask).toBeVisible();
    await expect(
      sheet.getByRole('radiogroup', { name: '¿En qué terminal cobraste?' }),
    ).toBeVisible();
    await expect(ask.getByRole('radio', { name: barra })).toBeVisible();
    await expect(ask.getByRole('radio', { name: caja })).toBeVisible();
  });
}
