import { expect, type Page } from '@playwright/test';
import { test } from './base';
import { enter, floorDrawn, giveOwnTable, leaveOrder, pairByLink, tapTable } from './helpers';
import { expectNoSideScroll, makeDishes, shot, tapFace, unique } from './r6-helpers';

/**
 * TM-1590 (#1590): the sync status row never moves the floor or the order screen when its words
 * change. On a phone, "Al día" beside "Con internet" took one row, and "No se pudo sincronizar"
 * with "1 sin subir" took two: the floor moved down mid-tap and the tap landed on the wrong
 * thing or was lost. Each test watches the first tile of the screen on every animation frame
 * while the row goes through its states, and none may differ by a pixel.
 */

const SCREENS = [
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
] as const;

/**
 * The tablet's push waits for `window.__push` to leave 'hold', then fails ('fail', a server error
 * of its own: not `unavailable`, which reads as no network) or goes through ('pass'). The test
 * decides when the status row changes, instead of racing the 5 s sync cycle.
 */
async function gatePush(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __push: 'hold' | 'fail' | 'pass' };
    // The tablet's own first cycles go through; the test holds the push once it has settled.
    w.__push = 'pass';
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, window.location.href).pathname !== '/v1/pos/sync/push') {
        return send(input, init);
      }
      while (w.__push === 'hold') await new Promise((r) => setTimeout(r, 50));
      if (w.__push === 'pass') return send(input, init);
      const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };
      return new Response(JSON.stringify({ error }), {
        status: 500,
        // tried again at the next poll, not after a pause that grows (#1724, `keepSalesOnTablet`)
        headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
      });
    };
  });
}

async function pushIs(page: Page, state: 'hold' | 'fail' | 'pass'): Promise<void> {
  await page.evaluate((s) => {
    (window as unknown as { __push: string }).__push = s;
  }, state);
}

/** Starts noting, on every animation frame, where the first tile of `selector` is. */
async function watch(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const seen = new Set<number>();
    (window as unknown as { __tops: Set<number> }).__tops = seen;
    const look = () => {
      const el = document.querySelector(sel);
      if (el !== null) seen.add(Math.round(el.getBoundingClientRect().top * 10) / 10);
      requestAnimationFrame(look);
    };
    look();
  }, selector);
}

/** Every different place the watched tile has been in, in pixels. */
async function tops(page: Page): Promise<number[]> {
  return page.evaluate(() => [...(window as unknown as { __tops: Set<number> }).__tops].sort());
}

/** The screen has drawn what it was waiting for: two frames on, nothing is still moving. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

for (const size of SCREENS) {
  test.describe(`status row at ${size.name}`, () => {
    test('the floor stays put as the row goes from syncing to "No se pudo sincronizar" to "Al día"', async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await giveOwnTable(page);
      const dish = unique('Agua');
      await makeDishes(page, [dish]);
      await gatePush(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await floorDrawn(page);
      const note = page.locator('.sync-note');
      await expect(note).toContainText('Al día');
      await pushIs(page, 'hold');
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await tapFace(page, dish);
      await leaveOrder(page);
      // The push is held: the order is unsent and the row says so.
      await expect(note).toContainText('Sincronizando…', { timeout: 15_000 });
      await expect(note.getByTestId('outbox-count')).toContainText('sin subir');
      await expect(page.locator('.pos-table').first()).toBeVisible();
      await settled(page);
      await watch(page, '.pos-table');
      await shot(page, `1590-${size.name}-syncing`);

      await pushIs(page, 'fail');
      await expect(note).toContainText('No se pudo sincronizar', { timeout: 30_000 });
      await expect(note.getByTestId('outbox-count')).toContainText('sin subir');
      await settled(page);
      await shot(page, `1590-${size.name}-failed`);

      await pushIs(page, 'pass');
      await expect(note).toContainText('Al día', { timeout: 30_000 });
      await expect(note.getByTestId('outbox-count')).toHaveCount(0);
      await settled(page);
      await shot(page, `1590-${size.name}-up-to-date`);

      expect(await tops(page), 'where the first table has been').toHaveLength(1);
    });

    test('the late chip takes no row and no width: the floor stays put', async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await giveOwnTable(page);
      const dish = unique('Agua');
      await makeDishes(page, [dish]);
      await gatePush(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await floorDrawn(page);
      const note = page.locator('.sync-note');
      await expect(note).toContainText('Al día');
      await pushIs(page, 'hold');
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await tapFace(page, dish);
      await leaveOrder(page);
      await pushIs(page, 'fail');
      await expect(note).toContainText('No se pudo sincronizar', { timeout: 30_000 });
      await expect(page.locator('.pos-table').first()).toBeVisible();
      await settled(page);
      await watch(page, '.pos-table');

      // The late chip needs a change a day old, and a device clock moved a day on locks the
      // screen: its words are put in the row by hand, exactly as the app draws them (SyncNote).
      await page.evaluate(() => {
        const late = document.createElement('span');
        late.className = 'chip chip-bad';
        late.dataset.testid = 'outbox-late';
        late.setAttribute('data-testid', 'outbox-late');
        late.textContent = 'Más de un día sin subir · avisa al gerente';
        document.querySelector('.sync-note')?.append(late);
      });
      await expect(note.getByTestId('outbox-late')).toBeVisible();
      // It stands alone: nothing else would fit beside it.
      if (size.width < 600) await expect(note.getByTestId('outbox-count')).toBeHidden();
      await settled(page);
      await shot(page, `1590-${size.name}-late`);
      const chip = await note.getByTestId('outbox-late').boundingBox();
      expect(
        (chip?.x ?? 0) + (chip?.width ?? 9999),
        'the late chip ends inside the screen',
      ).toBeLessThanOrEqual(size.width);
      await expectNoSideScroll(page);
      expect(await tops(page), 'where the first table has been').toHaveLength(1);
    });

    test('with no internet and a late change both words stay, on one line', async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await giveOwnTable(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await floorDrawn(page);
      await expect(page.locator('.pos-table').first()).toBeVisible();
      await expect(page.locator('.sync-note')).toContainText('Al día');
      await settled(page);
      await watch(page, '.pos-table');
      await context.setOffline(true);
      const note = page.locator('.sync-note');
      await expect(note.locator('.chip-button')).toBeVisible({ timeout: 30_000 });
      await page.evaluate(() => {
        const late = document.createElement('span');
        late.className = 'chip chip-bad';
        late.setAttribute('data-testid', 'outbox-late');
        late.innerHTML =
          'Más de un día sin subir<span class="chip-tail"> · avisa al gerente</span>';
        document.querySelector('.sync-note')?.append(late);
      });
      await settled(page);
      await shot(page, `1590-${size.name}-offline-late`);
      const offline = await note.locator('.chip-button').boundingBox();
      const late = await note.getByTestId('outbox-late').boundingBox();
      expect(offline).not.toBeNull();
      expect(late).not.toBeNull();
      expect(Math.abs((offline?.y ?? 0) - (late?.y ?? 99)), 'on one line').toBeLessThan(2);
      expect((late?.x ?? 0) + (late?.width ?? 9999), 'ends inside the screen').toBeLessThanOrEqual(
        size.width,
      );
      await expectNoSideScroll(page);
      expect(await tops(page), 'where the first table has been').toHaveLength(1);
    });

    test('the floor stays put as the row goes to "Sin internet" and back', async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await giveOwnTable(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await floorDrawn(page);
      await expect(page.locator('.pos-table').first()).toBeVisible();
      await expect(page.locator('.sync-note')).toContainText('Al día');
      await settled(page);
      await watch(page, '.pos-table');

      await context.setOffline(true);
      await expect(page.locator('.sync-note')).toContainText('Sin internet', { timeout: 30_000 });
      await settled(page);
      await shot(page, `1590-${size.name}-offline`);
      // The explanation the chip opens takes no room, and Escape (or a tap elsewhere) puts it away.
      await page.locator('.sync-note .chip-button').click();
      await expect(page.getByTestId('sync-explain')).toBeVisible();
      await shot(page, `1590-${size.name}-offline-explained`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('sync-explain')).toHaveCount(0);

      await context.setOffline(false);
      await expect(page.locator('.sync-note')).toContainText('Al día', { timeout: 30_000 });
      await settled(page);

      expect(await tops(page), 'where the first table has been').toHaveLength(1);
    });

    test('the order screen stays put as the row goes to "Sin internet" and back', async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const label = await giveOwnTable(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await floorDrawn(page);
      await tapTable(
        page,
        page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) }),
        page.getByRole('heading', { name: `Mesa ${label}` }),
      );
      await expect(page.locator('.pos-order .pos-tile').first()).toBeVisible();
      await expect(page.locator('.sync-note').first()).toBeAttached();
      await settled(page);
      await watch(page, '.pos-order .pos-tile');

      await context.setOffline(true);
      // The chip is the order's own on a phone, the greeting's on a tablet.
      await expect(
        page.getByRole('status').filter({ hasText: 'Sin internet' }).first(),
      ).toBeVisible({ timeout: 30_000 });
      await settled(page);
      await shot(page, `1590-${size.name}-order-offline`);
      // Lying over the screen, it covers neither the bar's title nor its buttons.
      // TM-2025: the chip can blink away between the check above and the measure (a retry reads
      // "Sincronizando…"): measure it when it is there, never wait out the test on it.
      const offlineChip = page.getByRole('status').filter({ hasText: 'Sin internet' }).first();
      const measured: { box: { y: number; height: number } | null } = { box: null };
      await expect
        .poll(
          async () => {
            measured.box = await offlineChip.boundingBox({ timeout: 2_000 }).catch(() => null);
            return measured.box !== null;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      const chip = measured.box;
      const bar = await page.locator('.pos-order-head').boundingBox();
      if (size.width < 600 && chip !== null && bar !== null) {
        expect(chip.y, 'the chip starts under the bar').toBeGreaterThanOrEqual(
          bar.y + bar.height - 1,
        );
      }

      await context.setOffline(false);
      await expect(page.getByRole('status').filter({ hasText: 'Sin internet' })).toHaveCount(0, {
        timeout: 30_000,
      });
      await settled(page);

      expect(await tops(page), 'where the first dish has been').toHaveLength(1);
    });
  });
}
