import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { pairByLink } from './helpers';
import {
  animationsEnded,
  navigation,
  OFFICE,
  openPlace,
  places,
  signInDemo,
  SIZE_NAMES,
  SIZES,
} from './shell-helpers';

/**
 * The frame's two layouts (#139, TM-2054), chosen by the width of the app, not the device: a phone
 * has a bar at the bottom; from a tablet up, a rail of icons with their names.
 */

async function noSidewaysScroll(page: Page): Promise<void> {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
}

/** Every control of the navigation is at least 48 px each way: a thumb on a busy floor. */
async function bigEnoughTargets(page: Page): Promise<void> {
  const boxes = await navigation(page)
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons.map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.textContent, width: r.width, height: r.height };
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.width, box.name).toBeGreaterThanOrEqual(48);
    expect(box.height, box.name).toBeGreaterThanOrEqual(48);
  }
}

async function railWidth(page: Page): Promise<number> {
  const box = await navigation(page).boundingBox();
  return box?.width ?? 0;
}

test.describe('the two layouts (#139)', () => {
  test('phone: a bar at the bottom, and the rest behind "Más"', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await signInDemo(page, 'dueño');
    expect(await places(page)).toEqual(['Finanzas', 'Reportes', 'Inventario', 'Costos', 'Más']);
    const bar = await navigation(page).boundingBox();
    expect(bar).not.toBeNull();
    // At the bottom of the screen, across it.
    expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeGreaterThan(SIZES.phone.height - 4);
    expect(bar?.width ?? 0).toBeGreaterThan(SIZES.phone.width - 4);

    await openPlace(page, 'Ajustes');
    await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeVisible();
    // "Más" shows that the current place is one of its own.
    await expect(navigation(page).getByRole('button', { name: /^Más/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  test('"Más" closes with Escape and gives the focus back', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await signInDemo(page, 'dueño');
    const more = navigation(page).getByRole('button', { name: /^Más/ });
    await more.click();
    await expect(page.getByRole('dialog', { name: 'Más' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(more).toBeFocused();
  });

  test('from a tablet up: one rail, every icon the same size and stroke (TM-2054)', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    for (const size of ['tabletPortrait', 'tabletLandscape', 'desktop'] as const) {
      await page.setViewportSize(SIZES[size]);
      await expect.poll(() => railWidth(page)).toBe(88);
      expect(await places(page)).toEqual(OFFICE);
    }
    const drawn = await navigation(page)
      .locator('.icon')
      .evaluateAll((icons) =>
        icons.map((icon) => {
          const { width, height, strokeWidth } = getComputedStyle(icon);
          return `${width} ${height} ${strokeWidth}`;
        }),
      );
    expect(drawn).toHaveLength(OFFICE.length);
    expect(new Set(drawn).size).toBe(1);
  });

  test('the mark travels in 0.3 s and the page comes in 24 px in 0.22 s (TM-2054)', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    await expect(page.getByRole('heading', { name: 'Finanzas', level: 1 })).toBeVisible();
    await animationsEnded(page);
    const nav = navigation(page);
    const before = await nav.boundingBox();
    const going = async (name: string) => {
      await nav.getByRole('button', { name }).click();
      return page.evaluate(() =>
        document.getAnimations().map((each) => {
          const effect = each.effect as KeyframeEffect;
          const first = effect.getKeyframes()[0];
          return {
            what: effect.target?.className,
            ms: effect.getTiming().duration,
            from: [first?.opacity, first?.translate],
          };
        }),
      );
    };
    const moves = await going('Reportes');
    expect(moves).toContainEqual(expect.objectContaining({ what: 'slide-tabs-mark', ms: 300 }));
    expect(moves).toContainEqual({ what: 'module', ms: 220, from: ['0', expect.anything()] });
    expect(await nav.boundingBox()).toEqual(before);
    await animationsEnded(page);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const calm = await going('Inventario');
    expect(calm.filter((m) => Number(m.ms) > 1)).toEqual([]);
  });

  test('turning the tablet changes the layout at once, and keeps the place', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletLandscape);
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Personal');
    await page.setViewportSize(SIZES.phone);
    await expect(page.getByRole('heading', { name: 'Personal', level: 1 })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: /^Más/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await page.setViewportSize(SIZES.tabletPortrait);
    await expect(navigation(page).getByRole('button', { name: 'Personal' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  for (const size of SIZE_NAMES) {
    test(`${size}: nothing wider than the screen, every target 48 px or more`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await signInDemo(page, 'dueño');
      await noSidewaysScroll(page);
      await bigEnoughTargets(page);
      await navigation(page).getByRole('button', { name: 'Reportes' }).click();
      await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
      await noSidewaysScroll(page);
    });
  }

  test('a phone turned with "Más" open closes it: its list is of the other layout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: /^Más/ }).click();
    await expect(page.getByRole('dialog', { name: 'Más' })).toBeVisible();
    await page.setViewportSize(SIZES.phone);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a phone on its side: "Más" and Punto de venta stay on screen', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await signInDemo(page, 'dueño');
    for (const name of [/^Más/, 'Punto de venta'])
      await expect(navigation(page).getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    await openPlace(page, 'Personal'); // the ones above scroll under them
    await expect(page.getByRole('heading', { name: 'Personal', level: 1 })).toBeVisible();
  });

  for (const [width, height] of [
    [844, 390],
    [720, 450],
  ] as const) {
    test(`a rail of ${String(height)} px: the focus and the page on screen are never under "Más" (TM-2057)`, async ({
      page,
    }) => {
      const nav = navigation(page);
      /** How far the bottom of a place is past the top of what stays at the bottom of the rail. */
      const covered = (place: Locator) =>
        place.evaluate((el) => {
          const end = document.querySelector('.rail .nav-end');
          return el.getBoundingClientRect().bottom - (end?.getBoundingClientRect().top ?? 0);
        });
      await page.setViewportSize({ width, height });
      await signInDemo(page, 'dueño');
      await nav.getByRole('button', { name: 'Finanzas', exact: true }).focus();
      for (const name of ['Reportes', 'Inventario', 'Costos', 'Menú', 'Personal']) {
        await page.keyboard.press('Tab');
        const place = nav.getByRole('button', { name, exact: true });
        await expect(place).toBeFocused();
        expect(await covered(place), name).toBeLessThanOrEqual(0);
      }
      // opened with the phone upright, then turned
      await page.setViewportSize({ width: 390, height: 844 });
      await openPlace(page, 'Personal');
      await page.setViewportSize({ width, height });
      const here = nav.getByRole('button', { name: 'Personal', exact: true });
      await expect(here).toBeInViewport({ ratio: 1 });
      await expect.poll(() => covered(here)).toBeLessThanOrEqual(0);
    });
  }

  test('320 px wide: the bar whole, with three digits of alerts, and the tab chosen in view', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.route(/\/v1\/alerts(\?|$)/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: { id: string }[] };
      const one = body.items[0];
      const items = Array.from({ length: 128 }, (_, n) => ({ ...one, id: `a${String(n)}` }));
      await route.fulfill({ response, json: { items, next_cursor: null } });
    });
    await signInDemo(page, 'dueño');
    const count = navigation(page).locator('.nav-count');
    await expect(count).toContainText('128');
    const box = await count.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(320);
    const cut = await navigation(page)
      .locator('.nav-label')
      .evaluateAll((all) =>
        all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
      );
    expect(cut).toEqual([]);
    await openPlace(page, 'Inventario');
    await page.getByRole('button', { name: 'Conteos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Conteos', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('button', { name: 'Conteos', exact: true })).toBeInViewport({
      ratio: 1,
    });
    await noSidewaysScroll(page);
  });

  test('360 px wide: no place of the owner is wider than the screen (#2052)', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await signInDemo(page, 'dueño');
    for (const place of [
      'Reportes',
      'Inventario',
      'Costos',
      'Finanzas',
      'Alertas',
      'Menú',
      'Personal',
      'Salón y mesas',
      'Estaciones',
      'Dispositivos',
      'Impresoras',
      'Ajustes',
    ]) {
      await openPlace(page, place);
      await expect(page.locator('main .module-loading, main [aria-busy="true"]')).toHaveCount(0);
      await noSidewaysScroll(page);
      await animationsEnded(page);
      const panel = await page
        .locator('main')
        .evaluate((main) => main.scrollWidth - main.clientWidth);
      expect(panel, place).toBeLessThanOrEqual(0);
    }
  });

  test('a main button sinks when pressed and shows its focus (#2052)', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Dispositivos');
    await animationsEnded(page);
    const button = page.getByRole('button', { name: 'Crear QR' });
    const look = () =>
      button.evaluate((el) => {
        const style = getComputedStyle(el);
        return { top: el.getBoundingClientRect().top, edge: style.boxShadow };
      });
    const resting = await look();
    await button.hover();
    await page.mouse.down();
    await expect.poll(async () => (await look()).top - resting.top).toBe(3);
    expect((await look()).edge).not.toBe(resting.edge);
    // Let go outside: pressed, never clicked.
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await expect(button).toHaveCSS('outline-style', 'solid');
    await expect(button).toHaveCSS('outline-width', '3px');
  });

  test('a mouse click on the very top of a main button counts, though it sinks (#2052)', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Dispositivos');
    await animationsEnded(page);
    const button = page.getByRole('button', { name: 'Crear QR' });
    await button.evaluate((el) => {
      el.addEventListener(
        'click',
        (e) => {
          e.stopImmediatePropagation();
          el.dataset.clicked = 'yes';
        },
        { capture: true },
      );
    });
    const box = await button.boundingBox();
    if (box === null) throw new Error('the button is not on screen');
    const resting = box.y;
    await page.mouse.move(box.x + box.width / 2, box.y + 1);
    await page.mouse.down();
    await expect.poll(async () => ((await button.boundingBox())?.y ?? 0) - resting).toBe(3);
    await page.mouse.up();
    await expect(button).toHaveAttribute('data-clicked', 'yes');
  });

  test('a field in error looks different with the focus on it (#2052)', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await openPlace(page, 'Inventario');
    await page.getByRole('button', { name: 'Nuevo insumo' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Guardar', exact: true }).click();
    const field = sheet.locator('.inv-text[aria-invalid=true]').first();
    await field.focus();
    // At rest the error is 2 px of wine (border and inset line): the focus must go past it.
    await expect(field).toHaveCSS('outline-style', 'solid');
    await expect(field).toHaveCSS('outline-width', '4px');
    await expect(field).toHaveCSS('outline-offset', '-4px');
  });

  test('a phone on its side: the lock screen keeps clear of the notch (#2052)', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'only Chromium can pretend to have a notch');
    await page.setViewportSize({ width: 844, height: 390 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47 } });
    await pairByLink(page);
    const person = await page.locator('.person').first().boundingBox();
    expect(person?.x).toBeGreaterThanOrEqual(47);
  });

  test('the keyboard reaches the navigation and lands on the screen it opens', async ({ page }) => {
    await signInDemo(page, 'dueño');
    const reports = navigation(page).getByRole('button', { name: 'Reportes' });
    await reports.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeFocused();
  });
});
