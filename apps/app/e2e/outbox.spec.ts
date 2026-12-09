import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import type { PushRequest, PushResponse } from '@tamal/api-client';
import type { APIRequestContext, Page } from '@playwright/test';
import { API_URL } from '../playwright.config';
import { es } from '../src/strings';
import { expect, navigation, signInAs, SIZES, test } from './fixtures';

/**
 * The outbox in a real browser, against the real mock API: what was sold on the device
 * reaches the server once, whatever happens to the network, the page or the server in
 * between, and a person is told what is going on, calmly (#143).
 *
 * Orders are made with the device check ("Diagnóstico"), the one screen that writes to the
 * local database today: a tap opens a test order, "Vaciar" cancels it, and each is a document
 * to send. The POS screens will go through the same write layer.
 */

test.use({ viewport: SIZES.tabletLandscape });

const PUSH = '**/v1/pos/sync/push';

/** Fulfilled by the test in the server's place: the browser needs to be told it may read it. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'Retry-After',
};

const idsIn = (body: PushRequest): string[] => (body.orders ?? []).map((order) => order.id);

/** Every order id the page sends to the server, in the order it sends them. */
function watchPushes(page: Page): { ids: string[]; times: number[] } {
  const seen = { ids: [] as string[], times: [] as number[] };
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/v1/pos/sync/push')) return;
    seen.ids.push(...idsIn(request.postDataJSON() as PushRequest));
    seen.times.push(Date.now());
  });
  return seen;
}

async function toDiagnostics(page: Page): Promise<void> {
  await navigation(page)
    .getByRole('button', { name: /^Cuenta de/ })
    .click();
  await page.getByRole('link', { name: es.account.diagnostics }).click();
  await expect(page.locator('.diag-item').first()).toBeVisible();
}

async function backToTheFrame(page: Page): Promise<void> {
  await page.getByRole('link', { name: es.common.back }).click();
  await expect(navigation(page)).toBeVisible();
}

/** Makes `count` orders on the device check: each is opened with one dish and cancelled. */
async function sell(page: Page, count: number): Promise<void> {
  for (let made = 0; made < count; made += 1) {
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await page.getByRole('button', { name: es.order.clear }).click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(0);
  }
}

/** The value beside "Por enviar" in the device check's "Base de datos local". */
async function waitingOnDevice(page: Page) {
  const panel = page.locator('.diag-local');
  if ((await panel.getAttribute('open')) === null) await page.getByText(es.local.title).click();
  return page.locator('.diag-facts div').filter({ hasText: es.local.pending }).locator('dd');
}

async function onServer(request: APIRequestContext, ids: readonly string[]): Promise<number> {
  let found = 0;
  for (const id of new Set(ids)) {
    if ((await request.get(`${API_URL}/v1/orders/${id}`)).ok()) found += 1;
  }
  return found;
}

const chip = (page: Page, label: string) => page.getByRole('button', { name: label });
const sheet = (page: Page) => page.getByRole('dialog').filter({ hasText: es.outbox.sheetTitle });
const bar = (page: Page) => page.locator('.conn');
/** The list's own headline, not the same words inside a longer sentence. */
const allSent = (page: Page) =>
  sheet(page).getByRole('heading', { name: es.outbox.sentTitle, exact: true });

test.describe('a shift with no network', () => {
  test('is all on the server, once, when the network is back', async ({
    page,
    context,
    request,
  }) => {
    const pushed = watchPushes(page);
    await signInAs(page, 'waiter');
    await expect(chip(page, es.outbox.chipLabel.sent)).toBeVisible();
    await toDiagnostics(page);

    await context.setOffline(true);
    await sell(page, 3);
    await backToTheFrame(page);

    // The bar says there is no network, and what the device is holding. Nothing was sent.
    await expect(bar(page)).toContainText(es.connection.offline);
    await expect(bar(page)).toContainText('3 cambios guardados en este dispositivo');
    await expect(chip(page, es.outbox.chipLabel.waiting(3))).toBeVisible();
    expect(pushed.ids).toEqual([]);

    // The list behind it: each order, since when, why it waits, and what to do meanwhile.
    await bar(page).getByRole('button', { name: es.outbox.see }).click();
    await expect(sheet(page).locator('.outbox-row')).toHaveCount(3);
    await expect(sheet(page).locator('.outbox-row').first()).toContainText(/^Cuenta \S+-\d{4}/);
    await expect(sheet(page)).toContainText(es.outbox.reason.offline);
    await expect(sheet(page)).toContainText(es.outbox.notLost);
    await expect(sheet(page).getByRole('button', { name: es.outbox.sendNow })).toHaveCount(0);

    // The network is back: they go by themselves, and the list says so.
    await context.setOffline(false);
    await expect(allSent(page)).toBeVisible({ timeout: 20_000 });
    await expect(sheet(page).locator('.outbox-row')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(chip(page, es.outbox.chipLabel.sent)).toBeVisible();

    // Exactly those three, each sent once.
    expect(new Set(pushed.ids).size).toBe(3);
    expect(pushed.ids).toHaveLength(3);
    expect(await onServer(request, pushed.ids)).toBe(3);
  });

  test('shows in red what has waited more than a day', async ({ page }) => {
    // The page's clock is the test's from the start, so that it can be moved.
    await page.clock.install();
    await signInAs(page, 'cashier');
    await toDiagnostics(page);
    // The server is gone; the sale was made yesterday morning.
    await page.route(/\/v1\//, (route) => route.abort());
    await page.clock.setFixedTime(new Date(Date.now() - 26 * 60 * 60 * 1000));
    await sell(page, 1);
    await page.clock.setFixedTime(new Date());
    await backToTheFrame(page);

    await expect(page.locator('.conn-danger')).toContainText(es.outbox.staleBar);
    const button = chip(page, es.outbox.chipLabel.attention);
    await expect(button.locator('.outbox-badge')).toBeVisible();
    await button.click();
    await expect(sheet(page)).toContainText(es.outbox.staleBadge);
    await expect(sheet(page)).toContainText('hace 1 día');
  });
});

test.describe('a push that is cut', () => {
  test('goes again under the same key after the page is killed, and changes nothing', async ({
    page,
  }) => {
    await page.goto('/diagnostico');
    await expect(page.getByText(es.status.upToDate)).toBeVisible();
    test.skip(
      await page.getByText(es.notPersistent).isVisible(),
      'this browser has no place to keep the database between visits',
    );

    const seen: { key: string | null; ids: string[]; outcomes: string[] }[] = [];
    let hold = true;
    await page.route(PUSH, async (route) => {
      const response = await route.fetch();
      const answer = (await response.json()) as PushResponse;
      seen.push({
        key: await route.request().headerValue('idempotency-key'),
        ids: idsIn(route.request().postDataJSON() as PushRequest),
        outcomes: answer.results.map((result) => result.outcome),
      });
      // The server took it. The first time, the page never hears: it is killed while waiting.
      if (!hold) await route.fulfill({ response });
    });

    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await expect.poll(() => seen.length).toBe(1);
    await expect(await waitingOnDevice(page)).toHaveText('1');

    hold = false;
    await page.reload();
    await expect.poll(() => seen.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    const [first, second] = seen;
    expect(first?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(second?.key).toBe(first?.key);
    expect(second?.ids).toEqual(first?.ids);
    expect(first?.outcomes).toEqual(['applied']);
    expect(second?.outcomes).toEqual(['unchanged']);
    await expect(await waitingOnDevice(page)).toHaveText('0');
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await page.getByRole('button', { name: es.order.clear }).click();
  });

  test('waits as long as the server asks, says so, and does not ask again before', async ({
    page,
  }) => {
    const pushed = watchPushes(page);
    let busy = true;
    await page.route(PUSH, async (route) => {
      if (!busy) return route.continue();
      busy = false;
      await route.fulfill({
        status: 503,
        headers: { ...CORS, 'retry-after': '4', 'content-type': 'text/plain' },
        body: 'Service Unavailable',
      });
    });
    await signInAs(page, 'cashier');
    await toDiagnostics(page);
    await sell(page, 1);
    await backToTheFrame(page);

    await expect(bar(page)).toContainText(es.outbox.count(1));
    await expect(bar(page)).toContainText(es.outbox.retrying);
    await expect(chip(page, es.outbox.chipLabel.sent)).toBeVisible({ timeout: 20_000 });
    // One push that was told to wait, one that got through, and nothing in between.
    expect(pushed.times.length).toBeGreaterThanOrEqual(2);
    expect((pushed.times[1] ?? 0) - (pushed.times[0] ?? 0)).toBeGreaterThanOrEqual(4000);
    expect(new Set(pushed.ids).size).toBe(1);
  });
});

test.describe('a document the server refuses', () => {
  test('is kept and shown, does not hold the next sale, and goes when a person asks again', async ({
    page,
    request,
  }) => {
    const pushed = watchPushes(page);
    let refuse = true;
    await page.route(PUSH, async (route) => {
      if (!refuse) return route.continue();
      const body = route.request().postDataJSON() as PushRequest;
      const answer: PushResponse = {
        results: idsIn(body).map((id) => ({
          entity: 'order',
          id,
          outcome: 'rejected',
          message: 'the document belongs to another location',
          flags: [],
        })),
        server_time: new Date().toISOString(),
      };
      await route.fulfill({ status: 200, headers: CORS, json: answer });
    });
    await signInAs(page, 'cashier');
    await toDiagnostics(page);
    await sell(page, 1);
    await backToTheFrame(page);

    // Said in red, on every screen, until someone deals with it.
    await expect(page.locator('.conn-danger')).toContainText(es.outbox.refusedBar(1));
    await expect(chip(page, es.outbox.chipLabel.attention)).toBeVisible();
    const refused = [...pushed.ids];
    expect(await onServer(request, refused)).toBe(0);

    // The next sale is not held back by it.
    refuse = false;
    await toDiagnostics(page);
    await sell(page, 1);
    await expect
      .poll(() =>
        onServer(
          request,
          pushed.ids.filter((id) => !refused.includes(id)),
        ),
      )
      .toBe(1);
    await backToTheFrame(page);
    await expect(page.locator('.conn-danger')).toContainText(es.outbox.refusedBar(1));

    // The list says which, with what the server answered, and offers to try again.
    await page.locator('.conn-danger').getByRole('button', { name: es.outbox.see }).click();
    await expect(sheet(page)).toContainText(es.outbox.refusedTitle);
    await expect(sheet(page).locator('.outbox-row')).toHaveCount(1);
    await sheet(page).getByText(es.outbox.refusedDetail).click();
    await expect(sheet(page)).toContainText('the document belongs to another location');
    await sheet(page).getByRole('button', { name: es.outbox.retryRefused }).click();
    await expect(allSent(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.conn-danger')).toHaveCount(0);
    expect(await onServer(request, refused)).toBe(1);
  });
});

test.describe('a cursor the server does not know', () => {
  test('brings a new snapshot, and what waited is still there and still goes', async ({
    page,
    request,
  }) => {
    const pushed = watchPushes(page);
    await page.goto('/diagnostico');
    await expect(page.getByText(es.status.upToDate)).toBeVisible();

    // The device holds a sale it could not send yet.
    let cut = true;
    await page.route(PUSH, (route) => (cut ? route.abort() : route.continue()));
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await expect(await waitingOnDevice(page)).toHaveText('1');

    // The server answers that the device's place means nothing to it.
    let disowned = false;
    const snapshot = page.waitForRequest(/\/v1\/pos\/snapshot/, { timeout: 60_000 });
    await page.route(/\/v1\/pos\/sync\/pull/, async (route) => {
      if (disowned) return route.continue();
      disowned = true;
      await route.fulfill({
        status: 200,
        headers: CORS,
        json: {
          cursor: '0',
          has_more: false,
          reset_required: true,
          changes: {},
          server_time: new Date().toISOString(),
        },
      });
    });
    await snapshot;
    await expect(page.getByText(es.status.upToDate)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await expect(await waitingOnDevice(page)).toHaveText('1');

    cut = false;
    await expect(await waitingOnDevice(page)).toHaveText('0', { timeout: 60_000 });
    expect(await onServer(request, pushed.ids)).toBe(1);
    await page.getByRole('button', { name: es.order.clear }).click();
  });
});

// ---- what a person sees: pictures, and the machine's accessibility checks -------------------

const SHOTS = process.env.TAMAL_OUTBOX_SHOTS ?? path.join(import.meta.dirname, '.screenshots');
mkdirSync(SHOTS, { recursive: true });
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function look(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  const summary = violations.map(
    ({ id, help, nodes }) =>
      `${id}: ${help}\n  ${nodes.map((node) => node.target.join(' ')).join('\n  ')}`,
  );
  expect(summary, name).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

for (const size of ['phone', 'tabletLandscape'] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`what a person sees (${size}, ${colorScheme})`, () => {
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });
      test.skip(({ browserName }) => browserName !== 'chromium', 'pictures are taken once');
      const name = (state: string) => `outbox-${size}-${colorScheme}-${state}`;

      test('all sent', async ({ page }) => {
        await signInAs(page, 'cashier');
        await chip(page, es.outbox.chipLabel.sent).click();
        await expect(allSent(page)).toBeVisible();
        await expect(sheet(page)).toContainText(es.outbox.lastSync('').slice(0, 22));
        await look(page, name('1-all-sent'));
      });

      test('waiting with no network', async ({ page }) => {
        await signInAs(page, 'cashier');
        await toDiagnostics(page);
        await page.context().setOffline(true);
        await sell(page, 3);
        await backToTheFrame(page);
        await expect(bar(page)).toContainText('3 cambios guardados');
        await look(page, name('2-waiting-bar'));
        await bar(page).getByRole('button', { name: es.outbox.see }).click();
        await expect(sheet(page).locator('.outbox-row')).toHaveCount(3);
        await look(page, name('3-waiting-list'));
      });

      test('needs attention', async ({ page }) => {
        await page.route(PUSH, async (route) => {
          const ids = idsIn(route.request().postDataJSON() as PushRequest);
          const answer: PushResponse = {
            results: ids.map((id) => ({
              entity: 'order',
              id,
              outcome: 'rejected',
              message: 'the document belongs to another location',
              flags: [],
            })),
            server_time: new Date().toISOString(),
          };
          await route.fulfill({ status: 200, headers: CORS, json: answer });
        });
        await signInAs(page, 'cashier');
        await toDiagnostics(page);
        await sell(page, 1);
        await backToTheFrame(page);
        await expect(page.locator('.conn-danger')).toContainText(es.outbox.refusedBar(1));
        await look(page, name('4-attention-bar'));
        await page.locator('.conn-danger').getByRole('button', { name: es.outbox.see }).click();
        await expect(sheet(page)).toContainText(es.outbox.refusedTitle);
        await sheet(page).getByText(es.outbox.refusedDetail).click();
        await look(page, name('5-attention-list'));
      });
    });
  }
}
