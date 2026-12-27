import { expect, type Page, test } from './base';
import { enter, giveOwnTable, openPay, pairByLink, tapDish } from './helpers';

/**
 * Which card terminal took a card payment (#1399, proposed), against the mock API. The demo has
 * no terminals, so each test adds its own to the tablet's download (`settings.card_terminals`)
 * and keeps what it sells on its own tablet (the push is answered by the page, and its body is
 * kept so the test can see which terminal the payment carries). The mock is shared and never
 * reset: every test makes its own dish and sells on a table of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Terminal {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string | null;
}
const BANORTE: Terminal = {
  id: '0c7e1399-0000-5000-8000-000000000001',
  name: 'Banorte',
  starts_on: '2020-01-01',
  ends_on: null,
};
const CLIP: Terminal = {
  id: '0c7e1399-0000-5000-8000-000000000002',
  name: 'Clip',
  starts_on: '2020-01-01',
  ends_on: null,
};
const ENDED: Terminal = {
  id: '0c7e1399-0000-5000-8000-000000000003',
  name: 'Vieja',
  starts_on: '2020-01-01',
  ends_on: '2020-12-31',
};

/** The page's own fetch adds `terminals` to every snapshot and keeps what a push carries. */
async function withTerminals(page: Page, terminals: Terminal[]): Promise<void> {
  await page.addInitScript((list) => {
    const w = window as unknown as { pushed: string[] };
    w.pushed = [];
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.href).pathname;
      if (path === '/v1/pos/sync/push') {
        w.pushed.push(typeof init?.body === 'string' ? init.body : '');
        const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };
        return new Response(JSON.stringify({ error }), {
          status: 500,
          // tried again at the next poll, not after a pause that grows (#1724, `keepSalesOnTablet`)
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
        });
      }
      const response = await send(input, init);
      if (path !== '/v1/pos/snapshot' || !response.ok) return response;
      const body = (await response.clone().json()) as { settings: Record<string, unknown> };
      body.settings.card_terminals = list;
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, terminals);
}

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

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/** Beto with a 200-peso check on a table of his own, the payment sheet open, "Tarjeta" chosen. */
async function payingByCard(page: Page, terminals: Terminal[]): Promise<void> {
  const label = await giveOwnTable(page);
  const name = unique('Cabrito');
  await makeDish(page, name, 20000);
  await withTerminals(page, terminals);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
    })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$200.00');
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  await sheet(page).getByRole('radio', { name: 'Tarjeta' }).check();
}

/**
 * The `terminal_id` of every card payment the tablet tried to push, in the order first pushed.
 * The push fails, so the same order goes again at every poll (#1724): each payment counts once,
 * by its id.
 */
async function pushedTerminals(page: Page): Promise<(string | undefined)[]> {
  return page.evaluate(() => {
    const w = window as unknown as { pushed: string[] };
    const found = new Map<string, string | undefined>();
    for (const text of w.pushed) {
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value !== null && typeof value === 'object') {
          const o = value as Record<string, unknown>;
          if (o.method === 'card' && 'amount' in o) {
            const id = typeof o.id === 'string' ? o.id : `no id ${String(found.size)}`;
            if (!found.has(id)) found.set(id, o.terminal_id as string | undefined);
          }
          Object.values(o).forEach(walk);
        }
      };
      try {
        walk(JSON.parse(text));
      } catch {
        /* not JSON */
      }
    }
    return [...found.values()];
  });
}

test.describe('the card terminal of a payment (#1399)', () => {
  test('no terminals: nothing is asked and the payment names none', async ({ page }) => {
    await payingByCard(page, []);
    await expect(sheet(page).getByTestId('card-terminals')).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Cobrar $200.00' }).click();
    await expect.poll(() => pushedTerminals(page)).toEqual([undefined]);
  });

  test('one terminal in use (an ended one does not count): no extra tap, and it is sent', async ({
    page,
  }) => {
    await payingByCard(page, [ENDED, BANORTE]);
    await expect(sheet(page).getByTestId('card-terminals')).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Cobrar $200.00' }).click();
    await expect.poll(() => pushedTerminals(page)).toEqual([BANORTE.id]);
  });

  test('two terminals: it asks which, offline too, and keeps the one picked', async ({ page }) => {
    await payingByCard(page, [BANORTE, CLIP]);
    const ask = sheet(page).getByTestId('card-terminals');
    await expect(ask).toBeVisible();
    // Charging before picking is told what is missing and takes nothing.
    // (the button is only aria-disabled, so a tap still reaches the form)
    await sheet(page).getByRole('button', { name: 'Cobrar $200.00' }).click({ force: true });
    await expect(sheet(page).getByText('Elige en qué terminal cobraste la tarjeta.')).toBeVisible();
    expect(await pushedTerminals(page)).toEqual([]);
    await ask.getByRole('radio', { name: 'Clip' }).check();
    await expect(sheet(page).getByText('Elige en qué terminal cobraste la tarjeta.')).toHaveCount(
      0,
    );
    await sheet(page).getByRole('button', { name: 'Cobrar $200.00' }).click();
    await expect.poll(() => pushedTerminals(page)).toEqual([CLIP.id]);
  });

  test('cash with two terminals asks nothing', async ({ page }) => {
    await payingByCard(page, [BANORTE, CLIP]);
    await sheet(page).getByRole('radio', { name: 'Efectivo' }).check();
    await expect(sheet(page).getByTestId('card-terminals')).toHaveCount(0);
  });
});
