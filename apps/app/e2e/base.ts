import { type Browser, type Locator, type Page, test as playwright } from '@playwright/test';

/**
 * `TAMAL_E2E_PRESS_MS=<ms>`: every locator click holds its press that long before the release
 * (Playwright's `delay`), a slow runner's click on demand (#1491). Playwright looks at what is
 * under the pointer at the press only: when the screen moves before the release, the release
 * lands on another element, the click is lost, and the step still passes. A spec that taps
 * before the screen settles then fails every time, not once in many CI runs. Never set in CI.
 * It reaches the specs that take `test` from here. A click given its own `timeout` is left as it
 * is: those are the retry loops (`leaveOrder`, `closeSheet`), whose short tries a held press
 * would use up.
 */
const PRESS_MS = Number(process.env.TAMAL_E2E_PRESS_MS ?? '0');
type Click = Locator['click'];

function holdPresses(page: Page): void {
  if (!(PRESS_MS > 0)) return;
  // Every locator of this worker shares one prototype: patched once, any page's clicks hold.
  const shared = Object.getPrototypeOf(page.locator('html')) as { click: Click; held?: true };
  if (shared.held === true) return;
  shared.held = true;
  const click = shared.click;
  shared.click = function (this: Locator, options?: Parameters<Click>[0]) {
    if (options?.timeout !== undefined) return click.call(this, options);
    return click.call(this, { delay: PRESS_MS, ...options });
  };
}

/**
 * The suite's `test`: when a test ends, the page's routes stop before its context closes (#1478).
 *
 * A route handler that reads the real answer (`route.fetch()`, then `.json()`) or asks the API
 * itself (`page.request`) can still be running when the test's last step passes: the tablet
 * pulls every 5 s, and a screen may ask again after the step the test waited on. Closing the
 * context then disposes that answer, the handler throws "Response has been disposed", and a test
 * whose steps all passed fails. `unrouteAll({ behavior: 'ignoreErrors' })` drops what those
 * handlers throw from then on; a handler that fails while the test still runs fails it as before.
 * Every spec imports `test` from here (or from `./scoped`, built on it); `src/e2e-specs-use-base.test.ts`
 * fails when one takes it from '@playwright/test' (#1480).
 */
/**
 * #1822 (proposed, "mesas-abiertas"): "Cerrar turno" asks "Hay 4 mesas abiertas. ¿Cerrar el turno
 * de todos modos?" when the location has open tables. The mock is shared and never reset, so
 * other tests' tables are open whenever a test closes its drawer: every page of the suite says
 * "Cerrar de todos modos" by itself (a Playwright locator handler, run before each action and
 * assertion). A test about that question takes the handler off (`keepOpenTablesAsk`).
 */
const openTablesGo = (page: Page) => page.getByTestId('open-tables-go');

export async function acceptOpenTablesAsk(page: Page): Promise<void> {
  await page.addLocatorHandler(openTablesGo(page), async (go) => {
    await go.click();
  });
}

export async function keepOpenTablesAsk(page: Page): Promise<void> {
  await page.removeLocatorHandler(openTablesGo(page));
}

/**
 * #1998 (proposed, "falta-motivo"): a count that differs from what the drawer should hold stops at
 * "Diferencia en el cajón" before the close. Most specs only count to get a corte, so every page
 * of the suite passes that step by itself, the same way (a chip when the sheet needs one, then
 * "Cerrar turno"), and one that does not differ never sees it. A test about the step takes the
 * handler off (`keepCloseReason`).
 */
const reasonSheet = (page: Page) => page.getByRole('dialog', { name: 'Diferencia en el cajón' });

export async function acceptCloseReason(page: Page): Promise<void> {
  await page.addLocatorHandler(reasonSheet(page), async (sheet) => {
    const close = sheet.getByRole('button', { name: 'Cerrar turno', exact: true });
    if (await close.isDisabled()) {
      await sheet.getByRole('button', { name: 'Cambio mal dado', exact: true }).click();
    }
    await close.click();
  });
}

export async function keepCloseReason(page: Page): Promise<void> {
  await page.removeLocatorHandler(reasonSheet(page));
}

/**
 * #1928: the suite runs the dev server, where React (19.2 and later) logs every component render
 * with `console.timeStamp` for its Performance Tracks, and only when that function exists at load.
 * Chromium keeps those calls to itself; Firefox reports each one as a console message, which
 * Playwright carries over its protocol and writes into the trace: 1,500 to 10,000 per test on CI
 * (3 to 7 in Chromium). That kept a loaded Firefox runner busy: its clicks took a median 50 to
 * 130 ms from press to release (Chromium 11 to 33 ms), time in which a late save, pull or notice
 * could move the screen. Every context of the suite, its own and the ones a spec opens with
 * `browser.newContext()` or `browser.newPage()`, takes the function away before the app loads.
 */
function noReactTracks(): void {
  Reflect.deleteProperty(console, 'timeStamp');
  if (typeof (console as { timeStamp?: unknown }).timeStamp === 'function') {
    Object.defineProperty(console, 'timeStamp', { value: undefined, configurable: true });
  }
}

function quietReactTracks(browser: Browser): void {
  // Every browser of this worker shares one prototype: patched once, every new context has it.
  // Not the reused context of `--ui` or `PW_TEST_REUSE_CONTEXT` (made another way), never in CI.
  const shared = Object.getPrototypeOf(browser) as {
    newContext: Browser['newContext'];
    quiet?: true;
  };
  if (shared.quiet === true) return;
  shared.quiet = true;
  const newContext = shared.newContext;
  shared.newContext = async function (this: Browser, ...args: Parameters<Browser['newContext']>) {
    const context = await newContext.apply(this, args);
    await context.addInitScript(noReactTracks);
    return context;
  };
}

export const test = playwright.extend({
  browser: [
    async ({ browser }, use) => {
      quietReactTracks(browser);
      await use(browser);
    },
    { scope: 'worker' },
  ],
  page: async ({ page }, use) => {
    holdPresses(page);
    await acceptOpenTablesAsk(page);
    await acceptCloseReason(page);
    await use(page);
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
});

export { expect } from '@playwright/test';
export type { Browser, BrowserContext, Page, Request, Route } from '@playwright/test';
