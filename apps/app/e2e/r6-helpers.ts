import { expect, type Page } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
  tapTable,
} from './helpers';

/**
 * Shared by the round-6 specs (#1278 to #1286, #1260): a tablet of its own with a table of its
 * own, dishes with names no other run uses, and the sizes every layout bug is checked at.
 */

export const OWNER = { Authorization: 'Bearer mock-owner' };
export const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/** The screens a layout bug must not come back on (ERMO 2026-12-20). */
export const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'portrait-800x1280', width: 800, height: 1280 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-390x667', width: 390, height: 667 },
  { name: 'phone-360x640', width: 360, height: 640 },
] as const;

export const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
export const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

export async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** Dishes of the first category, by name; archived by the menu reporter when the test ends. */
export async function makeDishes(
  page: Page,
  names: readonly string[],
  extra: Record<string, unknown> = {},
): Promise<string[]> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no menu.');
  const ids: string[] = [];
  for (const name of names) {
    const made = await post(page, '/menu/items', {
      name,
      category_id: category.id,
      price: 4500,
      ...extra,
    });
    ids.push(made.id);
  }
  return ids;
}

/** A paired tablet, Ana signed in, on the floor. Sales stay on the tablet. */
export async function floorAsAna(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  return label;
}

export async function openOwnTable(page: Page, label: string): Promise<void> {
  // TM-2025: tapped once the floor is settled, and again if the tile moved under the pointer.
  await tapTable(
    page,
    page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) }),
    page.getByRole('heading', { name: `Mesa ${label}` }),
  );
}

export async function tapFace(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

/** `TAMAL_SHOTS=<folder>` keeps a picture of the state, for the before/after check. */
export async function shot(page: Page, name: string): Promise<void> {
  const out = process.env.TAMAL_SHOTS;
  if (out !== undefined) await page.screenshot({ path: `${out}/${name}.png` });
}

/** No element of the page sticks out of the screen sideways. */
export async function expectNoSideScroll(page: Page): Promise<void> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(1);
}

export { openOrder };
