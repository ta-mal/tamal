import { AxeBuilder } from '@axe-core/playwright';
import type { Order, PosSnapshot, Role } from '@tamal/api-client';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { API_URL } from '../../playwright.config';
import { es } from '../../src/strings';
import { expect, navigation, signInAs } from '../fixtures';

/**
 * Helpers for the browser tests of the POS screens (the floor of #164, the order of #165).
 *
 * The mock API is one server for every test, and some tests push orders to it (a copy of the
 * demo's order at table 4, an order at T3). So a test here only relies on what is its own:
 * the tables it opens itself, which live in its own browser and are never pushed, and what it
 * puts in its own snapshot (`withSnapshot`). Only the test of the pull itself pushes.
 */

/** Signs in and waits for the floor with its tables: the snapshot is on the device. */
export async function openFloor(page: Page, role: Role = 'waiter'): Promise<void> {
  await signInAs(page, role);
  await expect(page.getByRole('heading', { level: 1, name: 'Mesas' })).toBeVisible();
  await expect(table(page, '1')).toBeVisible({ timeout: 15_000 });
}

/** The tile of a table, by its label: "4", "T2". */
export function table(page: Page, label: string): Locator {
  return page
    .locator('.pos-table')
    .filter({ has: page.locator('.pos-table-label', { hasText: new RegExp(`^Mesa ${label}$`) }) });
}

/** Taps a free table and answers how many people. Ends on the order's screen. */
export async function openTable(page: Page, label: string, guests: number | null): Promise<void> {
  await table(page, label).click();
  const sheet = page.getByRole('dialog', { name: es.pos.floor.openTable(label) });
  await sheet
    .getByRole('button', {
      name: guests === null ? es.pos.floor.openWithoutGuests : String(guests),
      exact: true,
    })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: `Mesa ${label}` })).toBeVisible();
}

/**
 * From an order back to the floor, leaving the order as it is: "Mesas" in the navigation, or,
 * on a phone, where an order hides the navigation, the system's back. (The arrow at the top
 * of an order is another thing: it frees a table that was opened and left empty.)
 */
export async function toFloor(page: Page): Promise<void> {
  const link = navigation(page).getByRole('link', { name: 'Mesas' });
  if (await link.isVisible()) await link.click();
  else await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Mesas' })).toBeVisible();
}

// ---- the order screen (#165) -----------------------------------------------------------------

/** The button of a dish in the menu, by its exact name. */
export function dish(page: Page, name: string): Locator {
  return page.locator('.pos-item').filter({ has: page.getByText(name, { exact: true }) });
}

/** Chooses a category of the menu (a chip on a phone, a row of the list on a wide screen). */
export async function category(page: Page, name: string): Promise<void> {
  await page
    .getByRole('group', { name: es.pos.menu.categories })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
}

/**
 * The ticket, wherever it is: beside the menu on a wide screen, or in the sheet that the bar
 * under the menu opens. Opens that sheet when it has to.
 */
export async function ticket(page: Page): Promise<Locator> {
  // The order's screen first: on the way there the floor is still what is on the page.
  await expect(page.locator('.pos-order')).toBeVisible();
  const beside = page.getByRole('complementary', { name: es.pos.ticket.title, exact: true });
  if (await beside.isVisible()) return beside;
  const sheet = page.getByRole('dialog', { name: new RegExp(`^${es.pos.ticket.title}`) });
  if (!(await sheet.isVisible())) {
    await page.locator('.pos-orderbar-sum').click();
    await settled(sheet);
  }
  return sheet;
}

/** The row of a line of the ticket, by the dish's name. */
export function line(within: Locator, name: string): Locator {
  return within.locator('.pos-line').filter({ hasText: name });
}

/** The sheet of a dish, by the dish's name. */
export function itemSheet(page: Page, name: string): Locator {
  return page.getByRole('dialog', { name: new RegExp(`^${name}`) });
}

/** What the server hands a new device: the demo restaurant's menu, floor and open orders. */
export async function snapshotOf(request: APIRequestContext): Promise<PosSnapshot> {
  const me = (await (await request.get(`${API_URL}/v1/me`)).json()) as {
    locations: { id: string }[];
  };
  const answer = await request.get(
    `${API_URL}/v1/pos/snapshot?location_id=${me.locations[0]?.id ?? ''}`,
  );
  return (await answer.json()) as PosSnapshot;
}

/**
 * Changes the snapshot on its way to the device: a dish that is sold out, a name that does
 * not fit. Only this page sees it; the server and the other tests are untouched. Call before
 * signing in.
 */
export async function withSnapshot(
  page: Page,
  change: (snapshot: PosSnapshot) => void,
): Promise<void> {
  await page.route(/\/v1\/pos\/snapshot/, async (route) => {
    const response = await route.fetch();
    const snapshot = (await response.json()) as PosSnapshot;
    change(snapshot);
    await route.fulfill({ response, json: snapshot });
  });
}

/** Another device pushes an order to the server: this device gets it with its next pull. */
export async function pushFromAnotherDevice(
  request: APIRequestContext,
  order: Order,
): Promise<void> {
  const pushed = await request.post(`${API_URL}/v1/pos/sync/push`, {
    data: {
      device_id: order.device_id,
      location_id: order.location_id,
      sent_at: new Date().toISOString(),
      orders: [order],
    },
  });
  expect(pushed.ok()).toBe(true);
}

/** Everything a finger or a keyboard can act on that is on screen, smaller than a finger. */
export async function tooSmall(page: Page): Promise<string[]> {
  return page.evaluate((tap) => {
    const selector = 'a[href], button, input, select, textarea, summary, [role="button"]';
    // A checkbox is hit through its label: the label is what must be big enough.
    const target = (element: HTMLElement) =>
      element.matches('input[type="checkbox"], input[type="radio"]')
        ? (element.closest('label') ?? element)
        : element;
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .map((element) => ({ element, box: target(element).getBoundingClientRect() }))
      .filter(({ box }) => box.width < tap - 0.5 || box.height < tap - 0.5)
      .map(
        ({ element, box }) =>
          `${element.tagName.toLowerCase()}.${element.className} "${element.innerText.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}`,
      );
  }, 48);
}

/**
 * Anything on screen that sticks out of the app to the right or to the left. What is inside a
 * row made to scroll sideways (the chips of a filter, the categories of the menu while they
 * are a row) is where it should be.
 */
export async function stickingOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const inSidewaysRow = (element: HTMLElement) => {
      if (element.closest('.chips:not(.chips-wrap)') !== null) return true;
      const categories = element.closest('.pos-cats');
      return categories !== null && getComputedStyle(categories).flexDirection === 'row';
    };
    const named = (element: Element | null) =>
      element === null ? '' : `${element.tagName.toLowerCase()}.${element.className}`;
    return [...document.querySelectorAll<HTMLElement>('.app *, dialog[open] *')]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .filter((element) => !element.closest('.skip-link, .sr-only') && !inSidewaysRow(element))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.right > width + 0.5 || box.left < -0.5))
      .map(({ element }) => `${named(element)} in ${named(element.parentElement)}`);
  });
}

/**
 * Text that does not fit its box and is cut: an element that hides its overflow and holds
 * more than it shows. One line that ends in "…" on purpose (a title in the top bar) is not
 * counted; it says so with `text-overflow: ellipsis`.
 */
export async function clippedText(page: Page, within = '.screen, dialog[open]'): Promise<string[]> {
  return page.evaluate((scope) => {
    const cut: string[] = [];
    for (const root of document.querySelectorAll<HTMLElement>(scope)) {
      for (const element of root.querySelectorAll<HTMLElement>('*')) {
        if (!element.checkVisibility({ visibilityProperty: true })) continue;
        if (element.closest('.sr-only') !== null) continue;
        const style = getComputedStyle(element);
        if (style.textOverflow === 'ellipsis') continue;
        const hidesX = style.overflowX === 'hidden' || style.overflowX === 'clip';
        const hidesY = style.overflowY === 'hidden' || style.overflowY === 'clip';
        const own = [...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
        );
        if (!own) continue;
        if (
          (hidesX && element.scrollWidth > element.clientWidth + 1) ||
          (hidesY && element.scrollHeight > element.clientHeight + 1)
        ) {
          cut.push(
            `${element.tagName.toLowerCase()}.${element.className} "${element.innerText.slice(0, 30)}"`,
          );
        }
      }
    }
    return cut;
  }, within);
}

/**
 * What a toast must never sit on: the navigation, the bar at the top of a screen, and the
 * bars with a screen's or a sheet's main actions.
 */
const NEVER_UNDER_A_TOAST = [
  '.rail',
  '.tabbar',
  '.topbar',
  '.pos-floor-actions',
  '.pos-orderbar',
  '.pos-ticket-foot',
  '.sheet-head',
  '.sheet-foot',
];

/**
 * The toast on screen, checked: it is whole inside the app, and it covers none of the things
 * above. Gives back what it covers (nothing, when all is well).
 */
export async function coveredByToast(page: Page): Promise<string[]> {
  const toast = page.locator('.toast');
  await expect(toast).toBeVisible();
  await painted(page);
  return page.evaluate((selectors) => {
    const box = document.querySelector('.toast')?.getBoundingClientRect();
    if (!box) return ['no toast'];
    const covered: string[] = [];
    const { clientWidth, clientHeight } = document.documentElement;
    if (box.left < 0 || box.top < 0 || box.right > clientWidth || box.bottom > clientHeight) {
      covered.push('the edge of the app');
    }
    for (const selector of selectors) {
      for (const element of document.querySelectorAll<HTMLElement>(selector)) {
        if (!element.checkVisibility({ visibilityProperty: true })) continue;
        const other = element.getBoundingClientRect();
        const apart =
          box.right <= other.left ||
          box.left >= other.right ||
          box.bottom <= other.top ||
          box.top >= other.bottom;
        if (!apart) covered.push(selector);
      }
    }
    return covered;
  }, NEVER_UNDER_A_TOAST);
}

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/**
 * Waits until what just changed has been painted in its final colours. With "reduce motion"
 * on, every change of style takes one very short transition (base.css): a picture or a
 * measure of contrast taken in that instant would see a chip half way between two states.
 */
export async function painted(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await Promise.allSettled(
      document
        .getAnimations()
        // A spinner turns for ever: it is not waited for.
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    );
    await frame();
  });
}

/**
 * Taps something that says it is unavailable (`aria-disabled`) and still answers a tap. The
 * test runner refuses to; a finger does not. It is tapped where it is once it stops moving.
 */
export async function tapAnyway(target: Locator): Promise<void> {
  await target.hover();
  await target.click({ force: true });
}

/** axe-core on the page as it is: WCAG 2.2 AA and best practices. */
export async function expectNoViolations(page: Page, where: string): Promise<void> {
  await painted(page);
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  // With what axe measured (the two colours of a contrast that is too low), so a failure in
  // CI can be understood without running it again.
  const summary = violations.map(
    ({ id, help, nodes }) =>
      `${id}: ${help}\n  ${nodes
        .map((node) => `${node.target.join(' ')}\n    ${node.failureSummary ?? ''}`)
        .join('\n  ')}`,
  );
  expect(summary, where).toEqual([]);
}

/** Waits until nothing in the sheet is still moving, so a measure is of the final layout. */
export async function settled(sheet: Locator): Promise<void> {
  await sheet.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
}
