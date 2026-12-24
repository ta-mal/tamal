import { expect, type Page } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * Shared by the round-8 logic specs (#1319 to #1330). Each test makes its own dishes (the
 * menu janitor archives them when the test ends) and its own table; its orders stay on its own
 * tablet (`keepSalesOnTablet`), so nothing is left on the shared mock but the dishes.
 */
export const OWNER = { Authorization: 'Bearer mock-owner' };
export const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

export const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
export const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
export const tableCard = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** Dishes of the demo's first category, made for this test: name -> price in centavos. */
export async function makeDishes(page: Page, prices: Record<string, number>): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  for (const [name, price] of Object.entries(prices)) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price },
    });
    expect(made.ok()).toBe(true);
  }
}

/** A kitchen printer for the browser; `answer` after `delayMs`: ok, or a failure (offline). */
export async function plugPrinter(page: Page, delayMs = 0, ok = true): Promise<void> {
  await page.addInitScript(
    ([delay, good]) => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () =>
          new Promise((done) => {
            setTimeout(() => {
              done(good ? { ok: true } : { ok: false, reason: 'offline' });
            }, delay);
          }),
      };
    },
    [delayMs, ok] as const,
  );
}

/** A tablet signed in as `who` on its own table; its label. */
export async function startTablet(
  page: Page,
  who: [string, string] = ['Beto', '2222'],
): Promise<string> {
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who[0], who[1]);
  return label;
}

/** Adds a dish to the order on screen by searching its name. */
export async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}
