import { test as playwright } from '@playwright/test';

/**
 * The suite's `test`: when a test ends, the page's routes stop before its context closes (#1478).
 *
 * A route handler that reads the real answer (`route.fetch()`, then `.json()`) or asks the API
 * itself (`page.request`) can still be running when the test's last step passes: the tablet
 * pulls every 5 s, and a screen may ask again after the step the test waited on. Closing the
 * context then disposes that answer, the handler throws "Response has been disposed", and a test
 * whose steps all passed fails. `unrouteAll({ behavior: 'ignoreErrors' })` drops what those
 * handlers throw from then on; a handler that fails while the test still runs fails it as before.
 * Specs that route with such a handler import `test` from here (or from `./scoped`, built on it).
 */
// TODO: #1480 a lint rule so every spec takes `test` from here, not from '@playwright/test'.
export const test = playwright.extend({
  page: async ({ page }, use) => {
    await use(page);
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
});

export { expect } from '@playwright/test';
export type { BrowserContext, Page, Request, Route } from '@playwright/test';
