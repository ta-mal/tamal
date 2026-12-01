import type { Page } from '@playwright/test';
import { es } from '../src/strings';
import { expect, navigation, signInAs, SIZE_NAMES, SIZES, type SizeName, test } from './fixtures';

/**
 * The frame at the four layouts: which navigation is on screen, how many panes, where a
 * sheet opens, and the rules that hold at every size (nothing wider than the screen, nothing
 * smaller than a finger).
 */

const TAP = 48;

/** What the design says each size shows. */
const LAYOUT: Record<
  SizeName,
  {
    nav: 'bar' | 'rail';
    railWidth?: number;
    labelledRail?: boolean;
    panes: string[];
    sheet: 'bottom' | 'dialog';
  }
> = {
  phone: { nav: 'bar', panes: ['main'], sheet: 'bottom' },
  tabletPortrait: { nav: 'rail', railWidth: 84, panes: ['list', 'main'], sheet: 'dialog' },
  tabletLandscape: {
    nav: 'rail',
    railWidth: 84,
    panes: ['list', 'main', 'aside'],
    sheet: 'dialog',
  },
  desktop: {
    nav: 'rail',
    railWidth: 232,
    labelledRail: true,
    panes: ['list', 'main', 'aside'],
    sheet: 'dialog',
  },
};

async function visiblePanes(page: Page): Promise<string[]> {
  // The screen is there (a module is downloaded the first time it is opened).
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const panes: string[] = [];
  for (const kind of ['list', 'main', 'aside']) {
    if (await page.locator(`.pane-${kind}`).isVisible()) panes.push(kind);
  }
  return panes;
}

/** Everything a finger or a keyboard can act on that is on screen, smaller than a finger. */
async function tooSmall(page: Page): Promise<string[]> {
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
  }, TAP);
}

/** Anything on screen that sticks out of the app to the right or to the left. */
async function stickingOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return [...document.querySelectorAll<HTMLElement>('.app *')]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .filter((element) => !element.closest('.skip-link, .sr-only'))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.right > width + 0.5 || box.left < -0.5))
      .map(({ element }) => `${element.tagName.toLowerCase()}.${element.className}`);
  });
}

for (const size of SIZE_NAMES) {
  const expected = LAYOUT[size];

  test.describe(`${size} (${SIZES[size].width}x${SIZES[size].height})`, () => {
    test.use({ viewport: SIZES[size] });

    test('shows its navigation: a bar at the bottom, or a rail at the side', async ({ page }) => {
      await signInAs(page, 'owner');
      const nav = await navigation(page).boundingBox();
      const { width, height } = SIZES[size];
      if (expected.nav === 'bar') {
        await expect(page.locator('.rail')).toBeHidden();
        expect(nav).toMatchObject({ x: 0, width });
        expect((nav?.y ?? 0) + (nav?.height ?? 0)).toBe(height);
      } else {
        await expect(page.locator('.tabbar')).toBeHidden();
        expect(nav).toMatchObject({ x: 0, y: 0, height, width: expected.railWidth });
        // The names of the families only fit, and only help, on the labelled rail.
        const family = navigation(page).getByText(es.groups.erp, { exact: true });
        await expect(family).toBeVisible({ visible: expected.labelledRail === true });
      }
    });

    test('shows one, two or three panes', async ({ page }) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario/conteos');
      expect(await visiblePanes(page)).toEqual(expected.panes);

      // The module's own address: on a phone it is the list to choose from.
      await page.goto('/inventario');
      expect(await visiblePanes(page)).toEqual(size === 'phone' ? ['list'] : expected.panes);
    });

    test('names the screen once, and offers the way back only where one pane fits', async ({
      page,
    }) => {
      await signInAs(page, 'owner');
      await page.goto('/inventario/conteos');
      const title = page.getByRole('heading', { level: 1 });
      await expect(title).toHaveCount(1);
      const back = page.getByRole('link', { name: es.common.back });
      if (size === 'phone') {
        await expect(title).toHaveText('Conteos', { useInnerText: true });
        await back.click();
        await expect(page).toHaveURL('/inventario');
      } else {
        await expect(title).toHaveText('Inventario', { useInnerText: true });
        await expect(back).toBeHidden();
        await expect(page.getByRole('heading', { level: 2, name: 'Conteos' })).toBeVisible();
      }
      await expect(page).toHaveTitle(/Inventario · Tamal$/);
    });

    test('opens the account as a sheet from the bottom, or as a dialog', async ({ page }) => {
      await signInAs(page, 'owner');
      await navigation(page)
        .getByRole('button', { name: /^Cuenta de/ })
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: es.account.signOut })).toBeVisible();
      // Where it ends up, once it has finished sliding in.
      const sheet = dialog.locator('.sheet-box');
      await sheet.evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      const box = await sheet.boundingBox();
      const { width, height } = SIZES[size];
      if (expected.sheet === 'bottom') {
        expect(box).toMatchObject({ x: 0, width });
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBe(height);
      } else {
        expect(box?.width).toBe(480);
        expect(box?.x).toBe((width - 480) / 2);
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(height);
      }
    });

    test('has nothing wider than the screen and nothing smaller than a finger', async ({
      page,
    }) => {
      const check = async (where: string) => {
        expect(await stickingOut(page), `sticking out: ${where}`).toEqual([]);
        expect(await tooSmall(page), `smaller than ${TAP}px: ${where}`).toEqual([]);
      };
      await page.goto('/entrar');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await check('sign-in');

      await signInAs(page, 'owner');
      await check('POS section');
      await page.goto('/inventario');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await check('module');
      await page.goto('/inventario/conteos');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await check('section');

      await navigation(page)
        .getByRole('button', { name: /^Cuenta de/ })
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await check('account');
      await page.keyboard.press('Escape');

      await page.goto('/diagnostico');
      await expect(page.getByText(es.status.upToDate)).toBeVisible();
      await page.getByText(es.settings.title).click();
      await page.getByText(es.local.title).click();
      await check('diagnostics');
    });
  });
}

test.describe('turning the device and resizing the window', () => {
  /** Where the big pieces are. Equal before and after a wait means nothing moved late. */
  const layout = (page: Page) =>
    page.evaluate(() =>
      ['.rail', '.tabbar', '.topbar', '.pane-list', '.pane-main', '.pane-aside'].map((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box ? [selector, box.x, box.y, box.width, box.height] : [selector];
      }),
    );

  test('the layout is final in the frame the size changes: nothing moves afterwards', async ({
    page,
  }) => {
    await page.setViewportSize(SIZES.tabletPortrait);
    await signInAs(page, 'owner');
    await page.goto('/inventario/conteos');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    for (const size of [
      SIZES.tabletLandscape,
      SIZES.phone,
      { width: 844, height: 390 },
      SIZES.desktop,
    ]) {
      await page.setViewportSize(size);
      // One frame later, no more: what is measured is what the stylesheet did by itself.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              resolve();
            });
          }),
      );
      const atOnce = await layout(page);
      await page.waitForTimeout(400);
      expect(await layout(page), `${size.width}x${size.height}`).toEqual(atOnce);
    }
  });

  test('a tablet turned on its side goes from two panes to three, and back', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletPortrait);
    await signInAs(page, 'owner');
    await page.goto('/inventario/conteos');
    expect(await visiblePanes(page)).toEqual(['list', 'main']);
    await page.setViewportSize(SIZES.tabletLandscape);
    expect(await visiblePanes(page)).toEqual(['list', 'main', 'aside']);
    await page.setViewportSize(SIZES.tabletPortrait);
    expect(await visiblePanes(page)).toEqual(['list', 'main']);
  });

  test('a phone on its side keeps every place of the rail on screen', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await signInAs(page, 'support');
    const rail = navigation(page);
    for (const link of await rail.getByRole('link').all()) await expect(link).toBeInViewport();
    await expect(rail.getByRole('button', { name: /^Cuenta de/ })).toBeInViewport();
    expect(await tooSmall(page)).toEqual([]);
  });

  test('the smallest phone still fits the bar and the screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await signInAs(page, 'owner');
    expect(await stickingOut(page)).toEqual([]);
    expect(await tooSmall(page)).toEqual([]);
  });
});

test.describe('the notch, the rounded corners and the home indicator', () => {
  /**
   * A browser on a desk has no safe areas. Capacitor gives them to the page as the
   * `--safe-area-inset-*` variables (tokens.css reads them first), so setting those is the
   * same as running on a device that has them.
   */
  const withInsets = (page: Page, insets: Record<'top' | 'right' | 'bottom' | 'left', number>) =>
    // Through the style object, not a <style> tag: the build's security policy refuses those.
    page.evaluate((safe) => {
      for (const [side, px] of Object.entries(safe)) {
        document.documentElement.style.setProperty(`--safe-area-inset-${side}`, `${px}px`);
      }
    }, insets);

  /** Everything a person reads or taps that is on screen and reaches into an unsafe edge. */
  const underTheEdges = (page: Page, insets: Record<'top' | 'right' | 'bottom' | 'left', number>) =>
    page.evaluate((safe) => {
      const { clientWidth: width, clientHeight: height } = document.documentElement;
      const selector = 'a[href], button, h1, h2, p, small, li, input';
      return [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((element) => element.checkVisibility({ visibilityProperty: true }))
        .filter((element) => !element.closest('.skip-link, .sr-only'))
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(
          ({ box }) =>
            box.width > 0 &&
            (box.top < safe.top - 0.5 ||
              box.left < safe.left - 0.5 ||
              box.right > width - safe.right + 0.5 ||
              box.bottom > height - safe.bottom + 0.5),
        )
        .map(({ element }) => `${element.tagName.toLowerCase()}.${element.className}`);
    }, insets);

  test('a phone held upright: nothing under the status bar or the home indicator', async ({
    page,
  }) => {
    const insets = { top: 59, right: 0, bottom: 34, left: 0 };
    await page.setViewportSize(SIZES.phone);
    await signInAs(page, 'owner');
    await withInsets(page, insets);
    expect(await underTheEdges(page, insets)).toEqual([]);
    // The skip link waits off screen until the keyboard reaches it, even under a tall status
    // bar (seen peeking out in the iOS simulator before this was checked).
    await expect(page.getByRole('link', { name: es.nav.skip })).not.toBeInViewport();

    await page.goto('/inventario');
    await withInsets(page, insets);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await underTheEdges(page, insets)).toEqual([]);

    // A sheet rises from the bottom: its last row stays above the home indicator.
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    const sheet = page.locator('.sheet-box');
    await sheet.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    const lastRow = await sheet.locator('.fine-print').boundingBox();
    expect((lastRow?.y ?? 0) + (lastRow?.height ?? 0)).toBeLessThanOrEqual(844 - 34);
  });

  test('a phone on its side: nothing under the notch or the corners', async ({ page }) => {
    const insets = { top: 0, right: 59, bottom: 21, left: 59 };
    const height = 390;
    await page.setViewportSize({ width: 844, height });
    await signInAs(page, 'owner');
    await page.goto('/inventario/conteos');
    await withInsets(page, insets);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // A pane scrolls, so its rows pass under the bottom edge on their way (and continue
    // below it, unseen): the sides and the top are what nothing may ever touch.
    expect(await underTheEdges(page, { ...insets, bottom: -10_000 })).toEqual([]);

    // What does not scroll stays above the home indicator...
    const account = await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .boundingBox();
    expect((account?.y ?? 0) + (account?.height ?? 0)).toBeLessThanOrEqual(height - insets.bottom);
    // ...and what scrolls can be scrolled clear of it.
    const lastRow = page.locator('.pane-list .row-link').last();
    await lastRow.scrollIntoViewIfNeeded();
    await page.locator('.pane-list').evaluate((pane) => {
      pane.scrollTop = pane.scrollHeight;
    });
    const row = await lastRow.boundingBox();
    expect((row?.y ?? 0) + (row?.height ?? 0)).toBeLessThanOrEqual(height - insets.bottom);
  });

  test('the screens outside the frame keep clear too', async ({ page }) => {
    const insets = { top: 59, right: 0, bottom: 34, left: 0 };
    await page.setViewportSize(SIZES.phone);
    await page.goto('/entrar');
    await withInsets(page, insets);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // The sign-in scrolls: what matters is that its top starts below the status bar.
    const mark = await page.locator('.mark').boundingBox();
    expect(mark?.y).toBeGreaterThanOrEqual(insets.top);

    await page.goto('/diagnostico');
    await withInsets(page, insets);
    await expect(page.getByText(es.status.upToDate)).toBeVisible();
    const title = await page.getByRole('heading', { level: 1 }).boundingBox();
    expect(title?.y).toBeGreaterThanOrEqual(insets.top);
    const print = await page.getByRole('button', { name: es.order.print }).boundingBox();
    expect((print?.y ?? 0) + (print?.height ?? 0)).toBeLessThanOrEqual(844 - insets.bottom);
  });
});

test.describe('keyboard and screen reader', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  // Safari on a Mac moves to links with Option+Tab unless the person changed a setting;
  // plain Tab only stops at form controls there. Every other browser uses Tab.
  let tab = 'Tab';
  test.beforeEach(({ browserName }) => {
    tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  });

  test('the first Tab offers to jump over the navigation', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/inventario');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press(tab);
    const skip = page.getByRole('link', { name: es.nav.skip });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
    // Not a jump to "#contenido": inside a shell that part of the address is the route.
    await expect(page).toHaveURL('/inventario');
  });

  test('every place is reached and opened with the keyboard alone', async ({ page }) => {
    await signInAs(page, 'cashier');
    await page.keyboard.press(tab); // the skip link
    await page.keyboard.press(tab);
    await expect(navigation(page).getByRole('link', { name: 'Mesas' })).toBeFocused();
    await page.keyboard.press(tab);
    await expect(navigation(page).getByRole('link', { name: 'Caja' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/venta/caja');
    // After a navigation the keyboard continues from the new screen.
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('the current place is marked for a screen reader', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/inventario/conteos');
    const rail = navigation(page);
    await expect(rail.getByRole('link', { name: 'Inventario' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(rail.locator('[aria-current="page"]')).toHaveCount(1);
    const list = page.getByRole('region', { name: es.placeholder.sectionsTitle });
    await expect(list.getByRole('link', { name: /^Conteos/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('a new screen is announced by its name', async ({ page }) => {
    await signInAs(page, 'owner');
    await navigation(page).getByRole('link', { name: 'Reportes' }).click();
    await expect(page.locator('[aria-live="polite"].sr-only')).toHaveText('Reportes · Tamal');
  });

  test('a sheet keeps the keyboard inside, closes with Escape and gives focus back', async ({
    page,
  }) => {
    await signInAs(page, 'owner');
    const account = navigation(page).getByRole('button', { name: /^Cuenta de/ });
    await account.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // The page behind cannot be reached: Tab only ever lands inside the dialog (or leaves
    // the page for the browser's own controls, which is the body here).
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(tab);
      const where = await page.evaluate(() => {
        const active = document.activeElement;
        return active === null || active === document.body || active.closest('dialog') !== null;
      });
      expect(where).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(account).toBeFocused();
  });

  test('a tap outside a sheet closes it', async ({ page }) => {
    await signInAs(page, 'owner');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.mouse.click(20, 20);
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('the theme chosen in the account menu applies at once and is remembered', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await signInAs(page, 'waiter');
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await background();
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await page.getByRole('button', { name: es.account.themes.dark }).click();
    await expect(page.getByRole('button', { name: es.account.themes.dark })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await background()).not.toBe(light);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await background()).not.toBe(light);
  });
});

test.describe('less motion', () => {
  test.use({ viewport: SIZES.phone });

  const sheetAnimation = (page: Page) =>
    page.evaluate(() => {
      const box = document.querySelector('.sheet-box');
      return box ? parseFloat(getComputedStyle(box).animationDuration) : null;
    });

  test('a sheet slides in', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await signInAs(page, 'owner');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    expect(await sheetAnimation(page)).toBeGreaterThan(0.1);
  });

  test('unless the person asked the system for less motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInAs(page, 'owner');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    expect(await sheetAnimation(page)).toBeLessThan(0.001);
  });
});
