import { expect } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * TM-2287 (proposed, recommended default, waiter loop r157): a party of 14 is "+", 1, 4, OK, four
 * taps, where "+" alone took eight. Own table, nothing sent: the count is held on the tablet.
 */
test('a party of 14 is said in 4 taps on the number pad, and "Personas" is not clipped', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

  // The label at 1024 px fits its box (it was clipped by chip 1).
  const short = page.locator('.pos-guest-ask-short');
  await expect(short).toBeVisible();
  const widths = await short.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(widths[0]).toBeLessThanOrEqual(widths[1] ?? 0);

  const more = page.getByRole('button', { name: 'Más personas' });
  await more.click(); // tap 1
  await expect(page.getByRole('heading', { name: '¿Cuántos?' })).toBeVisible();
  await page.getByRole('button', { name: '1', exact: true }).click(); // tap 2
  await page.getByRole('button', { name: '4', exact: true }).click(); // tap 3
  await page.getByRole('button', { name: 'OK', exact: true }).click(); // tap 4
  await expect(page.getByRole('heading', { name: '¿Cuántos?' })).toBeHidden();
  await expect(more).toHaveText('14+');
});
