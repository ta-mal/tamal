import { expect, test } from './base';
import { floorAsAna, openOwnTable, OWNER, post } from './r6-helpers';
import type { Page } from '@playwright/test';

/**
 * TM-2211 (waiter loop r144): a menu with 14 categories. A tablet shows every tab, one tap to any
 * of them (wrapped, never cut); a phone scrolls the row with arrows at both ends and ends it with
 * "Todas", a sheet of every category. The mock is shared: the 14 categories and their dishes are
 * made here and removed at the end, whatever happens.
 */
test.describe.configure({ mode: 'serial' });

const NAMES = [
  'Sopas',
  'Ensaladas',
  'Mariscos',
  'Carnes',
  'Desayunos',
  'Cervezas',
  'Cocteles',
  'Vinos',
  'Pastas',
  'Pizzas',
  'Postres',
  'Café',
  'Niños',
  'Extras',
];

async function withCategories(
  page: Page,
  count: number,
  run: (names: string[]) => Promise<void>,
): Promise<void> {
  const request = page.request;
  const tag = Math.random().toString(36).slice(2, 5);
  const names = NAMES.slice(0, count).map((name) => `${name} ${tag}`);
  const categories: string[] = [];
  const items: string[] = [];
  try {
    for (const name of names) {
      const category = await post(page, '/menu/categories', { name });
      categories.push(category.id);
      const item = await post(page, '/menu/items', {
        name: `Plato ${name}`,
        category_id: category.id,
        price: 4500,
      });
      items.push(item.id);
    }
    await run(names);
  } finally {
    for (const id of items) await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    for (const id of categories) {
      await request.delete(`/v1/menu/categories/${id}`, { headers: OWNER });
    }
  }
}

test('tall tablet 1024x900: every category is whole in the window, one tap to any', async ({
  page,
}) => {
  // The menu's column of a 1024 px tablet is about 457 px: the demo's 5 categories and 2 more
  // fit in two rows. A window 800 px tall or less keeps one row of tabs (the next tests).
  await withCategories(page, 2, async (names) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    const row = page.locator('.pos-cats');
    await expect(row.getByRole('button', { name: names[0] ?? '' })).toBeVisible();
    // It wraps, it does not scroll: no arrows, no Todas, nothing cut at an edge.
    await expect(row).not.toHaveAttribute('data-scroll', '');
    await expect(page.getByTestId('cats-next')).toHaveCount(0);
    await expect(page.getByTestId('cats-all')).toHaveCount(0);
    const cut = await row.evaluate((el) => {
      const edge = el.getBoundingClientRect();
      return [...el.querySelectorAll('button')].filter((chip) => {
        const r = chip.getBoundingClientRect();
        return r.right > edge.right + 1 || r.left < edge.left - 1 || r.bottom > edge.bottom + 1;
      }).length;
    });
    expect(cut, 'tabs cut at an edge').toBe(0);
    // One tap to the last category, then to the first.
    for (const name of [names[names.length - 1] ?? '', names[0] ?? '']) {
      await row.getByRole('button', { name }).click();
      await expect(row.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    }
  });
});

test('tablet 1024x768 has no height for a second row: one row, Todas reaches any', async ({
  page,
}) => {
  await withCategories(page, 2, async (names) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    const row = page.locator('.pos-cats');
    await expect(row.getByRole('button', { name: names[0] ?? '' })).toBeVisible();
    await expect(row).toHaveAttribute('data-scroll', '');
    const rows = await row.evaluate(
      (el) => new Set([...el.querySelectorAll('button')].map((chip) => chip.offsetTop)).size,
    );
    expect(rows, 'rows of tabs').toBe(1);
    await page.getByTestId('cats-all').click();
    const last = names[names.length - 1] ?? '';
    await page.getByTestId('cat-sheet').getByRole('button', { name: last }).click();
    await expect(row.getByRole('button', { name: last })).toHaveAttribute('aria-pressed', 'true');
  });
});

test('tablet 1024 with 14 more categories: over two rows it scrolls, Todas reaches any', async ({
  page,
}) => {
  await withCategories(page, NAMES.length, async (names) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    const row = page.locator('.pos-cats');
    await expect(row.getByRole('button', { name: names[0] ?? '' })).toBeVisible();
    await expect(row).toHaveAttribute('data-scroll', '');
    await expect(page.getByTestId('cats-next')).toBeVisible();
    await page.getByTestId('cats-all').scrollIntoViewIfNeeded();
    await page.getByTestId('cats-all').click();
    const last = names[names.length - 1] ?? '';
    await page.getByTestId('cat-sheet').getByRole('button', { name: last }).click();
    await expect(row.getByRole('button', { name: last })).toHaveAttribute('aria-pressed', 'true');
  });
});

test('phone 390x844: arrows both ways, and Todas opens every category', async ({ page }) => {
  await withCategories(page, NAMES.length, async (names) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    const row = page.locator('.pos-cats');
    await expect(row.getByRole('button', { name: names[0] ?? '' })).toBeVisible();
    await expect(page.getByTestId('cats-prev')).toHaveCount(0);
    const next = page.getByTestId('cats-next');
    await expect(next).toBeVisible();
    // Right, then back with the left arrow.
    await next.click();
    const prev = page.getByTestId('cats-prev');
    await expect(prev).toBeVisible();
    const away = await row.evaluate((el) => el.scrollLeft);
    expect(away).toBeGreaterThan(0);
    await prev.click();
    await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeLessThan(away);
    // Todas: a sheet of every category; one tap jumps there, closes it, and shows the tab whole.
    const all = page.getByTestId('cats-all');
    await all.scrollIntoViewIfNeeded();
    await all.click();
    const sheet = page.getByTestId('cat-sheet');
    await expect(sheet).toBeVisible();
    for (const name of names) await expect(sheet.getByRole('button', { name })).toBeVisible();
    const last = names[names.length - 1] ?? '';
    await sheet.getByRole('button', { name: last }).click();
    await expect(sheet).toHaveCount(0);
    const tab = row.getByRole('button', { name: last });
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => {
        const box = await tab.boundingBox();
        const edge = await row.boundingBox();
        if (box === null || edge === null) return false;
        return box.x >= edge.x - 1 && box.x + box.width <= edge.x + edge.width + 1;
      })
      .toBe(true);
  });
});
