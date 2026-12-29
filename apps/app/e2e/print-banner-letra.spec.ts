import { expect, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * TM-1968 (waiter loop r89): the banner a tablet with no printer shows after "Enviar" is the one
 * place a waiter must act by hand, so its title says what happened in words that are seen
 * ("No se imprimió la comanda de Cocina", not "Cocina" with the rest for a screen reader) and
 * nothing in it is under 13 px, the design's rule 7.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
];

async function post(page: Page, path: string, data: unknown): Promise<void> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the printer banner says "No se imprimió la comanda de Cocina" in sight, 13 px or more, at ${tag}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const table = await giveOwnTable(page);
    const stations = await page.request.get('/v1/stations', { headers: OWNER });
    const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
    const kitchen = list.find((s) => s.name === 'Cocina');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
    const taco = `Taco ${Math.random().toString(36).slice(2, 7)}`;
    await post(page, '/menu/items', {
      name: taco,
      category_id: category.id,
      price: 4000,
      station_id: kitchen.id,
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
      })
      .click();
    await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(taco);
    await tapDish(menu.getByRole('button', { name: new RegExp(taco) }));
    const order = page.getByRole('region', { name: 'Pedido', exact: true });
    await order.getByRole('button', { name: 'Enviar (1)' }).click();

    const banner = order.getByRole('alert');
    await expect(banner).toContainText('Aquí no hay una impresora conectada');
    // The title is drawn, not a screen reader's alone: it has a box on the screen.
    const title = banner.getByText('No se imprimió la comanda de Cocina', { exact: true });
    await expect(title).toBeVisible();
    const box = await title.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(100);

    // Every word in the banner is at least 13 px.
    const small = await banner.evaluate((root) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = (node.textContent ?? '').trim();
        const el = node.parentElement;
        if (text === '' || el === null) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const px = Number.parseFloat(getComputedStyle(el).fontSize);
        if (px < 13) out.push(`${text.slice(0, 40)} (${String(px)} px)`);
      }
      return out;
    });
    expect(small).toEqual([]);

    // The sentence that says what to do is 14 px, and the banner does not cut it.
    const tail = banner.getByText('Aquí no hay una impresora conectada');
    expect(await tail.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))).toBe(14);
    expect(await tail.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    // The banner, with its Reimprimir, is whole inside the screen.
    const all = await banner.boundingBox();
    expect((all?.y ?? 0) + (all?.height ?? 0)).toBeLessThanOrEqual(size.height);
    const reprint = banner.getByRole('button', { name: /^Reimprimir/ });
    await expect(reprint).toBeVisible();
    // The title and Reimprimir share the row without touching.
    const again = await reprint.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual((again?.x ?? 0) + 1);
    // The order's lines and Enviar's place are still on screen under the taller banner.
    const lines = await order.locator('.pos-ticket-scroll').boundingBox();
    expect(lines?.height ?? 0).toBeGreaterThan(40);
  });
}
