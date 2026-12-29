import { expect, type Page, test } from './base';

/**
 * #1928: React's dev Performance Tracks stay off in every context of the suite (see `base.ts`):
 * in Firefox each `console.timeStamp` call is a console message Playwright carries and records.
 */
async function tracksOff(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).not.toBeEmpty();
  expect(await page.evaluate(() => typeof console.timeStamp)).toBe('undefined');
}

test('the page of the test has no console.timeStamp', async ({ page }) => {
  await tracksOff(page);
});

test('a context or page a spec opens itself has none either', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL ?? '', locale: 'es-MX' });
  try {
    await tracksOff(await context.newPage());
  } finally {
    await context.close();
  }
  const page = await browser.newPage({ baseURL: baseURL ?? '', locale: 'es-MX' });
  try {
    await tracksOff(page);
  } finally {
    await page.close();
  }
});
