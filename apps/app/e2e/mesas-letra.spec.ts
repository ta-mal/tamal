import { expect, type Page } from '@playwright/test';
import { test } from './base';
import { enter, floorDrawn, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * TM-1965 (waiter loop r86): the design's rule 7, "nothing smaller than 13 px" (the 12 px names
 * under the rail's icons excepted), holds on the Mesas screen, and every tile's words sit whole
 * inside the tile. The tablet sizes the design names.
 */

const SIZES = [
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
];

/** Every text on the Mesas screen outside the rail, with its computed size in px. */
async function smallWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.querySelector('main') ?? document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      const el = node.parentElement;
      if (text === '' || el === null) continue;
      if (el.closest('nav, .rail, script, style') !== null) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const size = Number.parseFloat(getComputedStyle(el).fontSize);
      if (size < 13) out.push(`${text.slice(0, 40)} (${String(size)} px, ${el.className})`);
    }
    return out;
  });
}

/** How many tiles show whole in the first screen, with no scrolling. */
async function tilesInView(page: Page): Promise<number> {
  return page.evaluate(() => {
    let seen = 0;
    for (const tile of document.querySelectorAll('.pos-table')) {
      const box = tile.getBoundingClientRect();
      if (box.top >= 0 && box.bottom <= window.innerHeight) seen += 1;
    }
    return seen;
  });
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`no word on Mesas is under 13 px, and every tile holds its words at ${tag}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const label = await giveOwnTable(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    // A free table, and one with a table of its own opened by this test, are both on screen.
    const tiles = page.locator('.pos-table');
    await expect(tiles.first()).toBeVisible();
    await expect(page.locator('.pos-table', { hasText: label })).toBeVisible();
    await expect(page.getByText('Sincronizando…')).toHaveCount(0);

    expect(await smallWords(page)).toEqual([]);

    // No tile cuts its own words: nothing inside it spills past its edges.
    const count = await tiles.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const spill = await tiles.nth(i).evaluate((tile) => {
        const edge = tile.getBoundingClientRect();
        const bad: string[] = [];
        for (const el of tile.querySelectorAll('*')) {
          const box = el.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          if (
            box.left < edge.left - 1 ||
            box.right > edge.right + 1 ||
            box.top < edge.top - 1 ||
            box.bottom > edge.bottom + 1
          ) {
            bad.push(el.getAttribute('class') ?? el.tagName);
          }
        }
        if (tile.scrollWidth > tile.clientWidth + 1) bad.push('tile scrolls sideways');
        return bad;
      });
      expect(spill, `tile ${String(i)}`).toEqual([]);
    }
  });

  test(`a tile's key lines are 16 px, its state word 14 px, and 12 tiles show at ${tag}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const own: string[] = [];
    for (let n = 0; n < 12; n += 1) own.push(await giveOwnTable(page));
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await expect(page.getByText('Sincronizando…')).toHaveCount(0);
    // The test's own twelve tables are on the floor, so the count below is not the seed's.
    for (const label of own) {
      await expect(page.locator('.pos-table', { hasText: label })).toHaveCount(1);
    }
    // The first screen holds a dozen tiles at least, with 16 px key lines and 14 px state words.
    expect(await tilesInView(page)).toBeGreaterThanOrEqual(12);
    // No key line is cut or ends in an ellipsis: each is as wide as its own words.
    const cut = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.pos-floor .pos-table-who, .pos-floor .pos-table-time, .pos-floor .pos-table-amount',
        ),
      ]
        .filter((el) => el.getBoundingClientRect().width > 0 && el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.textContent} (${el.getAttribute('class') ?? ''})`),
    );
    expect(cut).toEqual([]);
    const sizes = await page.evaluate(() => {
      const px = (el: Element) => Number.parseFloat(getComputedStyle(el).fontSize);
      const visible = (el: Element) => el.getBoundingClientRect().width > 0;
      const pick = (sel: string) => [...document.querySelectorAll(sel)].filter(visible).map(px);
      return {
        who: pick('.pos-floor .pos-table-who'),
        foot: pick('.pos-floor .pos-table-foot'),
        pill: pick('.pos-floor .pos-table .pos-pill'),
      };
    });
    expect(sizes.foot.length).toBeGreaterThan(0);
    expect(sizes.pill.length).toBeGreaterThan(0);
    expect(sizes.who.length).toBeGreaterThan(0);
    expect(Math.min(...sizes.who)).toBeGreaterThanOrEqual(16);
    expect(Math.min(...sizes.foot)).toBeGreaterThanOrEqual(16);
    expect(Math.min(...sizes.pill)).toBeGreaterThanOrEqual(14);
  });
}
