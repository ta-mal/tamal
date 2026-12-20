import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { enter, leaveOrder, pairByLink } from './helpers';

/**
 * A table with two open orders (#1166): one tap asks which, and picking one opens it at once.
 * Two tablets open the same free table while one is offline, so the table ends with two orders.
 * The mock is shared and never reset, so the table exists only for this test.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function shareTable(context: BrowserContext, own: { id: string; label: string }) {
  await context.addInitScript((t) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        areas: { id: string }[];
        tables: Record<string, unknown>[];
      };
      const [area] = body.areas;
      if (area === undefined) return response;
      body.tables.push({
        id: t.id,
        area_id: area.id,
        label: t.label,
        seats: 4,
        sort_order: 1000,
        is_active: true,
        version: 1,
      });
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, own);
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function add(page: Page, dish: string): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await menu.getByRole('button', { name: new RegExp(dish) }).click();
}

test('a table with two orders asks which, and picking one opens it straight (#1166)', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
  const [taco, cola] = [unique('Taco'), unique('Cola')];
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  for (const [name, price] of [
    [taco, 7500],
    [cola, 3000],
  ] as const) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first?.id, price },
    });
    expect(made.ok()).toBe(true);
  }
  const contexts: BrowserContext[] = [];
  try {
    const tablets: Page[] = [];
    for (let n = 0; n < 2; n += 1) {
      const context = await browser.newContext({
        ...(baseURL === undefined ? {} : { baseURL }),
        locale: 'es-MX',
      });
      contexts.push(context);
      await shareTable(context, own);
      const tablet = await context.newPage();
      await pairByLink(tablet);
      await enter(tablet, 'Ana', '3333');
      await expect(tile(tablet, own.label)).toBeVisible();
      tablets.push(tablet);
    }
    const [a, b] = tablets;
    if (a === undefined || b === undefined) throw new Error('Two tablets expected.');
    // Neither sees the other's order: B is offline while both open the same free table.
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await tile(b, own.label).click();
    await add(b, cola);
    await leaveOrder(b);
    await b.context().setOffline(false);
    await leaveOrder(a);

    // Tapping the table now asks which: a sheet with both orders, not an order screen.
    await expect(async () => {
      await tile(a, own.label).click();
      try {
        await expect(a.getByText('Esta mesa tiene más de un pedido abierto')).toBeVisible({
          timeout: 2000,
        });
      } catch (error) {
        // B's order has not arrived yet: the tap opened the one order; go back and tap again.
        if (await a.getByTestId('order-total').isVisible()) await leaveOrder(a);
        throw error;
      }
    }).toPass({ timeout: 40_000 });
    const sheet = a.getByRole('dialog');
    await expect(sheet.getByRole('listitem')).toHaveCount(2);
    await sheet.getByRole('listitem').first().getByRole('button').click();
    await expect(a.getByRole('dialog')).toHaveCount(0);
    await expect(a.getByTestId('order-total')).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
