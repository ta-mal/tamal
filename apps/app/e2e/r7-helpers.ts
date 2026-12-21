import { expect, type Page } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { addDish, menu, send, ticket } from './ticket-helpers';

/**
 * Blind round 7, the layout issues (#1303 to #1306, #1260, #1287): a table of its own with real
 * dishes sent in rounds, and the sizes every layout bug is checked at (ERMO 2026-12-20).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

export const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'portrait-800x1280', width: 800, height: 1280 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-390x667', width: 390, height: 667 },
  { name: 'phone-360x640', width: 360, height: 640 },
] as const;
export type Size = (typeof SIZES)[number];
export const isPhone = (size: { width: number }): boolean => size.width <= 720;

/** `TAMAL_SHOTS=<folder>` keeps a picture (`TAMAL_SHOT_TAG` names the run: before, after). */
export async function shot(page: Page, name: string): Promise<void> {
  const out = process.env.TAMAL_SHOTS;
  if (out === undefined) return;
  const tag = process.env.TAMAL_SHOT_TAG ?? 'after';
  const size = page.viewportSize();
  await page.screenshot({
    path: `${out}/${tag}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/**
 * What a blind tester calls "clipped or overprinted", found by measuring: every visible piece of
 * text inside `root` (a CSS selector) must (1) lie inside every ancestor that clips it (an
 * `overflow: hidden` box; a scroller and an ellipsis or line clamp are meant to cut), (2) overlap
 * no other text, and (3) stay inside the window sideways unless a sideways scroller holds it.
 * Gives one line per problem, empty when the layout is clean.
 */
export async function layoutProblems(page: Page, root: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const top = document.querySelector(selector);
    if (top === null) return [`no ${selector}`];
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.trim().slice(0, 28)}"`;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.opacity !== '0';
    };
    const runs: { el: Element; r: DOMRect }[] = [];
    for (const el of top.querySelectorAll('*')) {
      for (const node of el.childNodes) {
        if (node.nodeType !== 3 || (node.textContent ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (r.width > 1 && r.height > 1 && shown(el)) runs.push({ el, r });
        }
      }
    }
    const out: string[] = [];
    for (const { el, r } of runs) {
      let scrolls = false;
      for (let p: Element | null = el; p !== null && p !== top.parentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX === 'auto' || s.overflowX === 'scroll') scrolls = true;
        const clips = s.overflowX === 'hidden' || s.overflowX === 'clip';
        const meant =
          s.textOverflow === 'ellipsis' ||
          s.webkitLineClamp !== 'none' ||
          p.scrollWidth <= p.clientWidth;
        if (p !== el && clips && !meant) {
          const b = p.getBoundingClientRect();
          if (r.left < b.left - 1 || r.right > b.right + 1)
            out.push(`clipped by ${name(p)}: ${name(el)}`);
        }
      }
      if (!scrolls && (r.left < -1 || r.right > window.innerWidth + 1))
        out.push(`off screen: ${name(el)}`);
    }
    for (let i = 0; i < runs.length; i += 1) {
      for (let j = i + 1; j < runs.length; j += 1) {
        const a = runs[i];
        const b = runs[j];
        if (a === undefined || b === undefined || a.el === b.el) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 2 && h > 2) out.push(`overprinted: ${name(a.el)} over ${name(b.el)}`);
      }
    }
    return [...new Set(out)];
  }, root);
}

/** Dishes with names no other run uses, on two stations (a tablet with no printer has two notices). */
export async function makeReal(page: Page, count: number, price = 4500): Promise<string[]> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  if (category === undefined || kitchen === undefined || bar === undefined) {
    throw new Error('The demo has no categories and no Cocina and Barra stations.');
  }
  const stamp = Math.random().toString(36).slice(2, 7);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = `Torta de pastor ${stamp}${String(i + 1)}`;
    names.push(name);
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: {
        name,
        category_id: category.id,
        price,
        station_id: i % 2 === 0 ? kitchen.id : bar.id,
      },
    });
    expect(made.ok()).toBe(true);
  }
  return names;
}

/** A paired tablet, the cashier Beto on the floor, with a table of its own: its label. */
export async function floorAsBeto(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  return label;
}

export async function openTable(page: Page, label: string): Promise<void> {
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
}

/**
 * A table with the dishes of each round added and sent, one "Enviar" per round (the rounds are
 * told apart by their `round_id`, so no wait between them): [5, 2, 2] is the order of #1303.
 */
export async function ordered(
  page: Page,
  size: { width: number; height: number },
  rounds: readonly number[],
): Promise<string[]> {
  const total = rounds.reduce((a, b) => a + b, 0);
  const names = await makeReal(page, total);
  const label = await floorAsBeto(page, size);
  await openTable(page, label);
  let at = 0;
  for (const count of rounds) {
    for (const name of names.slice(at, at + count)) await addDish(page, name, true);
    at += count;
    await send(page);
  }
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(total);
  return names;
}

/** Rows of whole dish tiles in view in the menu's box (a phone's order bar covers its foot). */
export async function dishRows(page: Page): Promise<number> {
  return page.evaluate(() => {
    const pane = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
    if (pane === undefined) return -1;
    const bar = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    // On a phone the ticket is a bar under the menu; on a tablet it is a column beside it.
    const under = bar !== undefined && bar.top >= pane.bottom - 4 ? bar.top : Infinity;
    const bottom = Math.min(pane.bottom, under, window.innerHeight);
    const tops = new Set<number>();
    for (const tile of document.querySelectorAll('.pos-order .pos-tile')) {
      const r = tile.getBoundingClientRect();
      // 6 px of slack: CI's fonts are a few px taller than a Mac's, and a row that fits by a hair
      // here is cut off there.
      if (r.top >= pane.top && r.bottom <= bottom - 6) tops.add(Math.round(r.top));
    }
    return tops.size;
  });
}

/** Where the pieces of the order screen stand, for the message of a failed row count. */
async function where(page: Page): Promise<string> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const sel of [
      '.pos-order-head',
      '.pos-search',
      '.pos-cats-bar',
      '.pos-menu',
      '.pos-tile',
      '.pos-ticket',
    ]) {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      const at =
        r === undefined ? 'none' : `${String(Math.round(r.top))}-${String(Math.round(r.bottom))}`;
      out.push(`${sel} ${at}`);
    }
    return out.join(', ');
  });
}

/** The menu shows at least two whole rows of dishes (ERMO 2026-12-20), whatever state the order is in. */
export async function twoRows(page: Page, state: string): Promise<void> {
  expect(await dishRows(page), `${state}: ${await where(page)}`).toBeGreaterThanOrEqual(2);
}

/** The whole menu again (the search box empty), waited for: the list re-ranks as it settles. */
export async function clearSearch(page: Page): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
  const tiles = () => page.locator('.pos-order .pos-tile').count();
  // "Lo más pedido" holds only what sold lately: on a quiet mock it is two dishes, one row. The
  // fullest category is then the one a waiter opens to see the menu.
  await page.waitForTimeout(300);
  if ((await tiles()) <= 3) {
    const chips = page.locator('.pos-cats .pos-chip');
    const counts = await chips.evaluateAll((all) =>
      all.map((chip) => Number(/(\d+)\s*$/.exec(chip.textContent)?.[1] ?? 0)),
    );
    const fullest = counts.indexOf(Math.max(...counts));
    if (fullest >= 0) await chips.nth(fullest).click();
  }
  await expect.poll(tiles).toBeGreaterThan(3);
}

/**
 * This tablet's location uses seats (or not), whatever the shared mock says: the page's own
 * `fetch` changes the download, as `giveOwnTable` does, so no other test sees it (and the seats of
 * another test never reach this one). Call it before the page loads the app.
 */
export async function seatsOnThisTablet(page: Page, on: boolean): Promise<void> {
  await page.addInitScript((seats) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as { location: Record<string, unknown> };
      body.location.seats_enabled = seats;
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, on);
}
