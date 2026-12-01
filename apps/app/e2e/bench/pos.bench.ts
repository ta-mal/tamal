import os from 'node:os';
import {
  centavos,
  decimal,
  type MenuItem,
  type Order,
  type PosSnapshot,
  type PullResponse,
  type Table,
} from '@tamal/api-client';
import { addLine, openOrder, sendLines } from '@tamal/pos-documents';
import { expect, type Page, test } from '@playwright/test';
import { BENCH_API_URL } from '../../playwright.bench.config';
import { es } from '../../src/strings';

/**
 * The floor and the order screen with a big restaurant, measured: 80 tables in 4 areas, 40
 * of them taken, and a menu of 300 dishes in 12 categories. With the page's processor slowed
 * down to stand in for a tablet's (`TAMAL_BENCH_SLOWDOWNS=1,4,6`; see `day.bench.ts`).
 *
 * Every time is taken in the page, from the tap to the frame after the screen changed:
 *
 * - the floor: from its address to 80 tables painted, and going back to it from an order;
 * - opening a table: from the tap on a number to the menu of the order painted;
 * - a tap on a dish, and on "one more", to the new quantity painted;
 * - a letter typed in the search, to the list that answers it painted, and how long the
 *   typing itself was held up (the longest task while typing);
 * - changing category, and a search that matches all 300 dishes;
 * - the longest frame while the 300 dishes scroll past.
 */

declare global {
  interface Window {
    /** Bench only: how long each slow keystroke took to reach the screen. */
    __slowKeys: number[];
  }
}

const SLOWDOWNS = (process.env.TAMAL_BENCH_SLOWDOWNS ?? '1,4,6').split(',').map(Number);
const TABLES = 80;
const AREAS = 4;
const DISHES = 300;
const CATEGORIES = 12;
const TAKEN = 40;

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const p95 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.floor(values.length * 0.95))
  ] ?? 0;
const ms = (value: number) => `${value.toFixed(0)} ms`;
const uuid = (kind: number, n: number) =>
  `00000000-0000-4000-8000-${String(kind * 100_000 + n).padStart(12, '0')}`;

const KINDS = ['Taco', 'Torta', 'Quesadilla', 'Agua', 'Cerveza', 'Postre', 'Sopa', 'Ensalada'];

/** The demo restaurant grown to the size of a big one, with half of its floor taken. */
function bigRestaurant(demo: PosSnapshot): PosSnapshot {
  const areas = Array.from({ length: AREAS }, (_, n) => ({
    id: uuid(1, n),
    location_id: demo.location.id,
    name: ['Salón', 'Terraza', 'Barra', 'Jardín'][n] ?? `Área ${n + 1}`,
    sort_order: n,
    version: 1,
  }));
  const tables: Table[] = Array.from({ length: TABLES }, (_, n) => ({
    id: uuid(2, n),
    area_id: areas[n % AREAS]?.id ?? '',
    label: String(n + 1),
    seats: 4,
    sort_order: n,
    version: 1,
  }));
  const categories = Array.from({ length: CATEGORIES }, (_, n) => ({
    id: uuid(3, n),
    name: `Categoría ${n + 1}`,
    sort_order: n,
    version: 1,
  }));
  const [first] = demo.menu_items;
  const plain = demo.menu_items.find((item) => (item.modifier_group_ids ?? []).length === 0);
  if (!first || !plain) throw new Error('the demo has dishes with and without options');
  const menu: MenuItem[] = Array.from({ length: DISHES }, (_, n) => ({
    // One in five asks for a choice, like the demo's tacos.
    ...(n % 5 === 0 ? first : plain),
    id: uuid(4, n),
    category_id: categories[n % CATEGORIES]?.id ?? '',
    name: `${KINDS[n % KINDS.length] ?? 'Platillo'} de la casa número ${n + 1}`,
    short_name: null,
    price: centavos(2500 + (n % 40) * 250),
    sort_order: n,
  }));

  const waiter = demo.staff.find((person) => person.role === 'waiter');
  const dish = menu.find((item) => (item.modifier_group_ids ?? []).length === 0);
  if (!waiter || !dish) throw new Error('the demo has a waiter');
  const orders: Order[] = tables.slice(0, TAKEN).map((table, n) => {
    const actor = { by: waiter.id, deviceId: uuid(9, 1), now: Date.now() - (n + 1) * 60_000 };
    let order = openOrder(
      {
        location: demo.location,
        folio: `Z-${String(n + 1).padStart(4, '0')}`,
        channel: 'dine_in',
        table: { id: table.id, label: table.label },
        guests: 2 + (n % 5),
      },
      actor,
    );
    for (let line = 0; line < 8; line += 1) {
      order = addLine(order, { item: dish, qty: decimal(String(1 + (line % 3))) }, actor);
    }
    return n % 3 === 0 ? order : sendLines(order, undefined, actor);
  });

  return {
    ...demo,
    cursor: '0',
    generated_at: new Date().toISOString(),
    areas,
    tables,
    menu_categories: categories,
    menu_items: menu,
    open_orders: orders,
  };
}

async function serve(page: Page): Promise<void> {
  let big: PosSnapshot | undefined;
  await page.route(/\/v1\/pos\/snapshot/, async (route) => {
    if (big === undefined) {
      const answer = await route.fetch();
      big = bigRestaurant((await answer.json()) as PosSnapshot);
    }
    await route.fulfill({ json: big });
  });
  await page.route(/\/v1\/pos\/sync\/pull/, async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') ?? '0';
    const answer: PullResponse = {
      cursor,
      has_more: false,
      changes: {},
      server_time: new Date().toISOString(),
    };
    await route.fulfill({ json: answer });
  });
}

/**
 * Does something in the page and times it there, to the frame after `done` became true.
 * `tap` is the selector of what to click, or text to type into the search.
 */
function timed(
  page: Page,
  action: { click: string } | { type: string },
  done: { selector: string; count?: number; text?: string },
): Promise<number> {
  return page.evaluate(
    ([what, until]) =>
      new Promise<number>((resolve, reject) => {
        const isDone = () => {
          const found = document.querySelectorAll<HTMLElement>(until.selector);
          if (until.count !== undefined && found.length !== until.count) return false;
          if (until.text !== undefined && found[0]?.innerText.trim() !== until.text) return false;
          return found.length > 0;
        };
        const started = performance.now();
        const finish = () => {
          // The next frame: it is painted, not only in the document.
          requestAnimationFrame(() => {
            resolve(performance.now() - started);
          });
        };
        const observer = new MutationObserver(() => {
          if (!isDone()) return;
          observer.disconnect();
          finish();
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
        });
        if ('click' in what) {
          const target = document.querySelector<HTMLElement>(what.click);
          if (!target) {
            reject(new Error(`nothing to tap: ${what.click}`));
            return;
          }
          target.click();
        } else {
          const field = document.querySelector<HTMLInputElement>('.pos-search input');
          if (!field) {
            reject(new Error('no search field'));
            return;
          }
          // As a keystroke does it: the value, then the event React listens to.
          const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          value?.set?.call(field, what.type);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }),
    [action, done] as const,
  );
}

/** The longest frame, in milliseconds, while the list of dishes is scrolled from top to bottom. */
function longestFrameWhileScrolling(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const list = document.querySelector<HTMLElement>('.pos-items');
        if (!list) {
          resolve(Number.NaN);
          return;
        }
        let worst = 0;
        let last = performance.now();
        const step = () => {
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
          if (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) {
            resolve(worst);
            return;
          }
          list.scrollTop += 120;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
}

for (const slowdown of SLOWDOWNS) {
  test(`the floor and an order, the page's processor slowed ${slowdown}x`, async ({
    page,
    context,
  }) => {
    await page.addInitScript((apiUrl) => {
      localStorage.setItem('tamal.apiBaseUrl', apiUrl);
    }, BENCH_API_URL);
    await serve(page);
    await page.goto('/entrar');
    await page.getByRole('button', { name: new RegExp(`^${es.roles.waiter}`) }).click();
    await expect(page.locator('.pos-table')).toHaveCount(TABLES, { timeout: 60_000 });

    const devtools = await context.newCDPSession(page);
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: slowdown });

    // ---- the floor ----
    const coldStarted = performance.now();
    await page.reload();
    await expect(page.locator('.pos-table')).toHaveCount(TABLES, { timeout: 60_000 });
    const cold = performance.now() - coldStarted;

    // A free table: 80 tables, 40 taken, so the last one is free.
    const open = await timed(
      page,
      { click: '.pos-table.is-free' },
      { selector: '.pos-key', count: 12 },
    );
    const toOrder = await timed(
      page,
      { click: '.pos-key:nth-child(4)' },
      { selector: '.pos-item' },
    );

    // ---- the order ----
    // A dish with no options, so one tap adds it: the second of the first category.
    const dish = '.pos-items li:nth-child(2) .pos-item';
    const first = await timed(page, { click: dish }, { selector: '.pos-ticket .pos-line' });
    const taps: number[] = [];
    for (let n = 2; n <= 31; n += 1) {
      taps.push(
        await timed(
          page,
          { click: dish },
          { selector: '.pos-ticket .pos-stepper-value', text: String(n) },
        ),
      );
    }
    const steps: number[] = [];
    for (let n = 32; n <= 51; n += 1) {
      steps.push(
        await timed(
          page,
          { click: '.pos-ticket .pos-stepper .pos-step:last-child' },
          { selector: '.pos-ticket .pos-stepper-value', text: String(n) },
        ),
      );
    }

    const categoryChange = await timed(
      page,
      { click: '.pos-cat:nth-child(5)' },
      { selector: '.pos-cat:nth-child(5)[aria-pressed="true"]' },
    );

    // Typing "taco de la casa" at the speed of a fast thumb. What matters is that no letter
    // waits for the list: the browser reports every keystroke that took 16 ms or more to
    // reach the screen (its Event Timing; the faster ones are not reported at all).
    await page.evaluate(() => {
      window.__slowKeys = [];
      // The threshold is in the standard and not yet in TypeScript's description of it.
      const slow: PerformanceObserverInit & { durationThreshold: number } = {
        type: 'event',
        durationThreshold: 16,
      };
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__slowKeys.push(entry.duration);
      }).observe(slow);
    });
    const query = 'taco de la casa';
    const typingStarted = performance.now();
    await page.locator('.pos-search input').pressSequentially(query, { delay: 60 });
    await expect(page.locator('.pos-items > li')).toHaveCount(Math.ceil(DISHES / KINDS.length));
    const typing = performance.now() - typingStarted - query.length * 60;
    // One more frame, so the last keystroke is reported too.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const slowKeys = await page.evaluate(() => window.__slowKeys);
    // A search every dish matches: 300 buttons at once.
    const all = await timed(page, { type: 'casa' }, { selector: '.pos-items > li', count: DISHES });
    const frame = await longestFrameWhileScrolling(page);

    // ---- back to the floor, with the order on it ----
    const back = await timed(
      page,
      { click: '.rail a.nav-item' },
      { selector: '.pos-table', count: TABLES },
    );

    console.log(
      [
        '',
        `The floor and an order in Chromium on ${os.cpus()[0]?.model ?? 'this machine'}, main thread slowed ${slowdown}x`,
        `  ${TABLES} tables (${TAKEN} taken), ${DISHES} dishes in ${CATEGORIES} categories`,
        `  the floor, from its address to ${TABLES} tables painted: ${ms(cold)}`,
        `  tap a free table, to the sheet painted: ${ms(open)}`,
        `  tap how many guests, to the order's menu painted: ${ms(toOrder)}`,
        `  tap a dish, to the first line painted: ${ms(first)}`,
        `  tap a dish again, to the new quantity painted: median ${ms(median(taps))}, p95 ${ms(p95(taps))}`,
        `  tap "one more" on the ticket, to the new quantity painted: median ${ms(median(steps))}, p95 ${ms(p95(steps))}`,
        `  change category (25 dishes), to it painted: ${ms(categoryChange)}`,
        `  typing ${query.length} letters in the search: ${slowKeys.length} keystrokes took 16 ms or more to show (worst ${ms(Math.max(0, ...slowKeys))}); the list was right within ${ms(Math.max(0, typing))} of the last one (the test's own waiting included)`,
        `  a search that matches all ${DISHES} dishes, to them painted: ${ms(all)}`,
        `  scrolling the ${DISHES} dishes: longest frame ${ms(frame)}`,
        `  back to the floor, to ${TABLES} tables painted: ${ms(back)}`,
        '',
      ].join('\n'),
    );
    expect(taps.length).toBe(30);
  });
}
