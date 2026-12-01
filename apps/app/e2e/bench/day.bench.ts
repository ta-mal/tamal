import os from 'node:os';
import type { Order, PullResponse } from '@tamal/api-client';
import { expect, type Page, test } from '@playwright/test';
import { BENCH_API_URL } from '../../playwright.bench.config';
import { bigSnapshot, DAY, sellTheDay } from '../../src/local/day.testing';
import { T0, testStore } from '../../src/local/fixtures.testing';
import { q } from '../../src/local/index';
import { es } from '../../src/strings';

/**
 * A day of service in a real browser: 150 dishes, 400 orders, 3,000 lines, on the app's own
 * local database (SQLite in WebAssembly, in a worker, stored by the browser).
 *
 * The server is played by this test: the snapshot is a restaurant-sized menu and the pull
 * brings the day's orders, a hundred to a page, as another device sold them. The app then does
 * what it does on a tablet. Measured, with the page's processor slowed down:
 *
 * - how long the app takes to save one page of a pull,
 * - a tap on a dish, from the finger to the new line on the screen,
 * - the write test of the diagnostics screen (changes saved one after another),
 * - the integrity check over the whole day.
 *
 * `TAMAL_BENCH_SLOWDOWNS=1,4,6` chooses the slowdowns (1 is this machine as it is). The
 * slowdown is the one of Chromium's developer tools: it holds back the page's main thread,
 * where React, the money rules and the JSON work run. It does not slow the SQLite worker.
 */

const SLOWDOWNS = (process.env.TAMAL_BENCH_SLOWDOWNS ?? '1,4,6').split(',').map(Number);
const PAGE_SIZE = 100;

let day: Order[] = [];

test.beforeAll(async () => {
  // The day, sold on a pretend device with the same write layer the app uses.
  const other = testStore();
  await other.local.incoming.snapshot(bigSnapshot());
  await other.local.device.pair('C');
  day = await sellTheDay(other.local, other.clock, T0 - 10 * 3_600_000);
  expect((await other.local.read(q.counts())).orders).toBe(DAY.orders);
});

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const p95 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.floor(values.length * 0.95))
  ] ?? 0;
const ms = (value: number) => `${value.toFixed(0)} ms`;

/** Plays the server: the big snapshot, then the day in pages. Says when each page was asked for. */
async function serveTheDay(page: Page): Promise<{ asked: number[] }> {
  const asked: number[] = [];
  const snapshot = { ...bigSnapshot(), cursor: '0', generated_at: new Date().toISOString() };
  await page.route(/\/v1\/pos\/snapshot/, (route) => route.fulfill({ json: snapshot }));
  await page.route(/\/v1\/pos\/sync\/pull/, async (route) => {
    asked.push(performance.now());
    const cursor = Number(new URL(route.request().url()).searchParams.get('cursor') ?? 0);
    const orders = day.slice(cursor, cursor + PAGE_SIZE);
    const next = cursor + orders.length;
    const answer: PullResponse = {
      cursor: String(next),
      has_more: next < day.length,
      changes: { orders },
      server_time: new Date().toISOString(),
    };
    await route.fulfill({ json: answer });
  });
  return { asked };
}

/** A tap on a dish, timed in the page from the click to the new line being on the screen. */
function tapAndWait(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const list = document.querySelector('.diag-order');
        const button = document.querySelector<HTMLButtonElement>('.diag-item:not([disabled])');
        if (!list || !button) throw new Error('The screen is not ready.');
        const before = document.querySelectorAll('.diag-order-lines li').length;
        const started = performance.now();
        const observer = new MutationObserver(() => {
          if (document.querySelectorAll('.diag-order-lines li').length > before) {
            observer.disconnect();
            // The next frame: the line is painted, not only in the document.
            requestAnimationFrame(() => {
              resolve(performance.now() - started);
            });
          }
        });
        observer.observe(list, { childList: true, subtree: true });
        button.click();
      }),
  );
}

for (const slowdown of SLOWDOWNS) {
  test(`a day of service, the page's processor slowed ${slowdown}x`, async ({ page, context }) => {
    await page.addInitScript((apiUrl) => {
      localStorage.setItem('tamal.apiBaseUrl', apiUrl);
    }, BENCH_API_URL);
    const devtools = await context.newCDPSession(page);
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
    const server = await serveTheDay(page);

    // ---- first load: the snapshot, then the whole day ----
    const started = performance.now();
    await page.goto('/diagnostico');
    await page.getByText(es.local.title).click();
    const orders = page
      .locator('.diag-facts div')
      .filter({ hasText: es.local.orders })
      .locator('dd');
    await expect(orders).toContainText(`${DAY.open} abiertos de ${DAY.orders}`, {
      timeout: 120_000,
    });
    const loaded = performance.now() - started;
    // From one page being asked for to the next: the app saved a page of 100 orders in between.
    const pages = server.asked.slice(1, 5).map((at, n) => at - (server.asked[n] ?? at));
    await expect(page.locator('.diag-item')).toHaveCount(DAY.items);

    // ---- taps ----
    const taps: number[] = [];
    for (let n = 0; n < 40; n += 1) taps.push(await tapAndWait(page));
    const saved = Number(
      /en (\d+) ms/.exec(await page.locator('.diag-tap').innerText())?.[1] ?? Number.NaN,
    );

    // ---- the write test: changes saved one after another for ten seconds ----
    await page.getByRole('button', { name: es.local.burst }).click();
    const done = page.getByText(/cambios guardados\. Cada uno:/);
    await expect(done).toBeVisible({ timeout: 60_000 });
    const burst = /^(\d+) cambios guardados\. Cada uno: (\d+) ms \(el más lento, (\d+) ms\)/.exec(
      await done.innerText(),
    );

    // ---- the integrity check, over everything ----
    const checkStarted = performance.now();
    await page.getByRole('button', { name: es.local.check }).click();
    await expect(page.getByText(/^Base de datos íntegra/)).toBeVisible({ timeout: 60_000 });
    const checked = performance.now() - checkStarted;

    const engine = await page
      .locator('.diag-facts div')
      .filter({ hasText: es.local.engine })
      .locator('dd')
      .innerText();
    console.log(
      [
        '',
        `A day of service in Chromium on ${os.cpus()[0]?.model ?? 'this machine'}, main thread slowed ${slowdown}x`,
        `  ${engine}`,
        `  first load (app, snapshot of ${DAY.items} dishes, ${DAY.orders} orders pulled): ${ms(loaded)}`,
        `  pull: one page of ${PAGE_SIZE} orders saved and shown: median ${ms(median(pages))}`,
        `  tap a dish, to the new line painted: median ${ms(median(taps))}, p95 ${ms(p95(taps))}`,
        `  last tap, saved and read back: ${ms(saved)}`,
        `  write test: ${burst?.[1] ?? '?'} changes in 10 s, each ${burst?.[2] ?? '?'} ms (slowest ${burst?.[3] ?? '?'} ms)`,
        `  integrity check of the whole day: ${ms(checked)}`,
        '',
      ].join('\n'),
    );
    expect(Number(burst?.[1])).toBeGreaterThan(0);
  });
}
