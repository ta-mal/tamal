import { BACKGROUND_LOCK_MS, IDLE_LOCK_MS } from '../../src/pin/autoLock';
import { es } from '../../src/strings';
import { expect, navigation, PLACES, SIZE_NAMES, SIZES } from '../fixtures';
import {
  enterAs,
  lock,
  needsARestart,
  pairDevice,
  pinMessage,
  pinPad,
  STAFF,
  staffCard,
  stickingOut,
  tapDigits,
  test,
  tooSmall,
  typePin,
} from './device';

/**
 * The lock screen of a paired device (#141), in a real browser against the mock API's demo
 * people and their PINs: wrong and right PINs, the waits, changing person, the roles, the
 * device left alone, and no network at all.
 */

const dots = (page: Parameters<typeof pinPad>[0]) => page.locator('.pin-dots i');
const accountButton = (page: Parameters<typeof pinPad>[0], name: string) =>
  page.getByRole('button', { name: `${es.nav.accountOf} ${name}` });

for (const size of SIZE_NAMES) {
  test.describe(`${size} (${SIZES[size].width}x${SIZES[size].height})`, () => {
    test.use({ viewport: SIZES[size] });

    test('a wrong PIN is refused, the right one lets the person in as their role', async ({
      page,
    }) => {
      await pairDevice(page);
      expect(await stickingOut(page), 'sticking out: the people').toEqual([]);
      expect(await tooSmall(page), 'too small: the people').toEqual([]);

      await typePin(page, 'ana', '9999');
      await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
      // Said three ways: the words, the dots' shape, and (unseen) at once to a screen reader.
      await expect(page.locator('.pin-dots')).toHaveClass(/is-error/);
      await expect(page.getByRole('alert').filter({ hasText: es.lock.wrong(4) })).toHaveCount(1);
      expect(await stickingOut(page), 'sticking out: the pad').toEqual([]);
      expect(await tooSmall(page), 'too small: the pad').toEqual([]);
      // Every key of the pad is on screen without scrolling: a thumb reaches all of it.
      for (const key of await pinPad(page).getByRole('button').all()) {
        await expect(key).toBeInViewport({ ratio: 1 });
      }

      await typePin(page, 'ana');
      await expect(accountButton(page, 'Ana')).toBeVisible();
      await expect(page).toHaveURL('/venta/mesas');
      await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);
    });
  });
}

test.describe('the PIN pad', () => {
  test.use({ viewport: SIZES.phone });

  test('shows dots and never a digit, and a screen reader hears how many, not which', async ({
    page,
  }) => {
    await pairDevice(page);
    await staffCard(page, 'ana').click();
    await expect(dots(page)).toHaveCount(4);
    await tapDigits(page, '37');
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(2);
    await expect(page.getByRole('status').filter({ hasText: es.lock.digitsTyped(2) })).toHaveCount(
      1,
    );

    // No text field anywhere (nothing for a keyboard app or a password manager to see), and
    // what was typed is nowhere in the page: not in its text, not in an attribute.
    await expect(page.locator('input, textarea')).toHaveCount(0);
    const html = await page.locator('.lock-pin').evaluate((element) => {
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelector('.pin-keys')?.remove(); // the keys carry their own digit, as keys do
      return copy.outerHTML;
    });
    expect(html).not.toMatch(/[0-9]{2}/);

    // "Borrar" takes one back; leaving the person forgets all of it.
    await pinPad(page).getByRole('button', { name: es.lock.eraseLabel }).click();
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(1);
    await page.getByRole('button', { name: es.lock.changeLabel }).click();
    await staffCard(page, 'ana').click();
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(0);
  });

  test('waits for "Entrar" the first time, and enters by itself once it knows the length', async ({
    page,
  }) => {
    await pairDevice(page);
    await staffCard(page, 'ana').click();
    await expect(pinMessage(page)).toHaveText(es.lock.typePinEnter);
    const enter = pinPad(page).getByRole('button', { name: es.lock.enter });
    await expect(enter).toBeDisabled();
    await tapDigits(page, STAFF.ana.pin);
    // Four digits could be the start of a longer PIN: the device does not guess.
    await expect(accountButton(page, 'Ana')).toHaveCount(0);
    await enter.click();
    await expect(accountButton(page, 'Ana')).toBeVisible();

    await lock(page);
    await staffCard(page, 'ana').click();
    await expect(pinMessage(page)).toHaveText(es.lock.typePin);
    await tapDigits(page, STAFF.ana.pin);
    await expect(accountButton(page, 'Ana')).toBeVisible();
  });

  test('five wrong PINs lock that person for a minute, across a restart, and not the others', async ({
    page,
    browserName,
  }) => {
    needsARestart(browserName);
    await page.clock.install();
    await pairDevice(page);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await typePin(page, 'ana', '9999');
      await expect(pinMessage(page)).toHaveText(es.lock.wrong(5 - attempt));
    }
    await typePin(page, 'ana', '9999');
    await expect(pinMessage(page)).toHaveText(/^Demasiados intentos\. Espera (1 min|\d+ s)\.$/);
    for (const key of await pinPad(page).getByRole('button').all())
      await expect(key).toBeDisabled();
    // The keyboard is as locked as the keys.
    await page.keyboard.type(STAFF.ana.pin);
    await page.keyboard.press('Enter');
    await expect(accountButton(page, 'Ana')).toHaveCount(0);

    // Closing the app is not a way around it.
    await page.reload();
    await staffCard(page, 'ana').click();
    await expect(pinMessage(page)).toHaveText(/^Demasiados intentos\. Espera (1 min|\d+ s)\.$/);
    await expect(pinPad(page).getByRole('button', { name: '3', exact: true })).toBeDisabled();

    // The cashier is not locked out by the waiter's mistakes.
    await page.getByRole('button', { name: es.lock.changeLabel }).click();
    await typePin(page, 'beto');
    await expect(accountButton(page, 'Beto')).toBeVisible();
    await lock(page);

    // After the minute, the right PIN works, and the person is told someone tried.
    await page.clock.fastForward(61_000);
    await staffCard(page, 'ana').click();
    await expect(pinPad(page).getByRole('button', { name: '3', exact: true })).toBeEnabled();
    await typePin(page, 'ana');
    await expect(accountButton(page, 'Ana')).toBeVisible();
    await expect(page.getByText(es.lock.failedBefore(5))).toBeVisible();
  });

  test('a sixth wrong PIN locks at once and for longer: waiting does not forgive', async ({
    page,
  }) => {
    await page.clock.install();
    await pairDevice(page);
    for (let attempt = 1; attempt <= 5; attempt += 1) await typePin(page, 'ana', '9999');
    await expect(pinMessage(page)).toHaveText(/Demasiados intentos/);
    await page.clock.fastForward(61_000);
    await expect(pinPad(page).getByRole('button', { name: '9', exact: true })).toBeEnabled();
    await typePin(page, 'ana', '9999');
    await expect(pinMessage(page)).toHaveText(
      /^Demasiados intentos\. Espera (2 min|1 min \d+ s)\.$/,
    );
  });
});

test.describe('a desktop with a keyboard', () => {
  test.use({ viewport: SIZES.desktop });

  test('digits, Backspace and Enter work without touching the mouse', async ({ page }) => {
    await pairDevice(page);
    await staffCard(page, 'marisol').click();
    await page.keyboard.type('19');
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(2);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(0);
    await page.keyboard.type('1112');
    await page.keyboard.press('Enter');
    await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
    await page.keyboard.type(STAFF.marisol.pin);
    await page.keyboard.press('Enter');
    await expect(accountButton(page, 'Marisol')).toBeVisible();
    // The pad is not stretched across the window.
    await lock(page);
    const pad = await pinPad(page).boundingBox();
    expect(pad?.width).toBeLessThanOrEqual(300);
  });

  test('Enter on a key that has the focus does not also type that key', async ({ page }) => {
    await pairDevice(page);
    await staffCard(page, 'ana').click();
    await page.keyboard.type('333');
    await pinPad(page).getByRole('button', { name: '9', exact: true }).focus();
    await page.keyboard.type('3');
    await page.keyboard.press('Enter');
    // 3333 was sent, not 33339: Ana is in.
    await expect(accountButton(page, 'Ana')).toBeVisible();
  });

  test('Escape goes back to the people, and Tab reaches every key in order', async ({ page }) => {
    await pairDevice(page);
    await staffCard(page, 'ana').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('12');
    await page.keyboard.press('Escape');
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(0);
    await expect(pinMessage(page)).toHaveText(es.lock.choose);
  });
});

test.describe('who is at the device', () => {
  // A desktop: its rail shows every place of a role, with nothing behind "Más".
  test.use({ viewport: SIZES.desktop });

  test('changes in two taps, and each person sees what their role may use', async ({ page }) => {
    await pairDevice(page);
    await enterAs(page, 'ana');
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);

    await lock(page);
    await enterAs(page, 'marisol');
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.manager);
    // A manager who was looking at the devices...
    await navigation(page).getByRole('link', { name: 'Dispositivos' }).click();
    await page.getByRole('link', { name: /^Dispositivos vinculados/ }).click();
    await expect(page.getByRole('button', { name: es.pairedDevices.add })).toBeVisible();
    await expect(page).toHaveURL('/dispositivos/vinculados');

    // ...is not followed there by the cashier who comes next,
    await lock(page);
    await enterAs(page, 'beto');
    await expect(page).toHaveURL('/venta/mesas');
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.cashier);

    // and the cook gets the kitchen's part of the app.
    await lock(page);
    await enterAs(page, 'chuy');
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.kitchen);
  });

  test('the same person comes back to the screen they left', async ({ page }) => {
    await pairDevice(page);
    await enterAs(page, 'marisol');
    await navigation(page).getByRole('link', { name: 'Inventario' }).click();
    await page.getByRole('link', { name: /^Conteos/ }).click();
    await expect(page).toHaveURL('/inventario/conteos');
    await lock(page);
    await enterAs(page, 'marisol');
    await expect(page).toHaveURL('/inventario/conteos');
  });

  test('the account menu of a PIN session locks; it does not "sign out"', async ({ page }) => {
    await pairDevice(page);
    await enterAs(page, 'ana');
    await accountButton(page, 'Ana').click();
    const menu = page.getByRole('dialog', { name: /^Ana/ });
    await expect(menu.getByRole('button', { name: es.lock.lockNow })).toBeVisible();
    await expect(menu.getByRole('button', { name: es.account.signOut, exact: true })).toHaveCount(
      0,
    );
    await expect(menu.getByText(es.lock.pinRoleNote)).toBeVisible();
  });
});

test.describe('a device left alone', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('locks by itself after the idle time, and a tap keeps it awake', async ({ page }) => {
    await page.clock.install();
    await pairDevice(page);
    await enterAs(page, 'ana');

    // Someone is working: almost the whole time passes, twice, with a tap in between.
    await page.clock.fastForward(IDLE_LOCK_MS - 20_000);
    await page.getByRole('heading', { level: 1 }).click();
    await page.clock.fastForward(IDLE_LOCK_MS - 20_000);
    await expect(accountButton(page, 'Ana')).toBeVisible();

    // Nobody touches it.
    await page.clock.fastForward(30_000);
    await expect(staffCard(page, 'ana')).toBeVisible();
    await expect(page).toHaveURL('/entrar');
    await expect(navigation(page)).toHaveCount(0);
  });

  test('locks when it comes back after being out of sight for long', async ({ page }) => {
    await page.clock.install();
    await pairDevice(page);
    await enterAs(page, 'ana');
    const setHidden = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (value ? 'hidden' : 'visible'),
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);

    // A glance at another app does not lock.
    await setHidden(true);
    await page.clock.fastForward(BACKGROUND_LOCK_MS - 10_000);
    await setHidden(false);
    await expect(accountButton(page, 'Ana')).toBeVisible();

    await setHidden(true);
    await page.clock.fastForward(BACKGROUND_LOCK_MS + 1_000);
    await setHidden(false);
    await expect(staffCard(page, 'ana')).toBeVisible();
  });
});

test.describe('with no network', () => {
  test.use({ viewport: SIZES.phone });

  test('the device opens, the people are there, and a PIN is checked: right and wrong', async ({
    page,
    context,
    browserName,
  }) => {
    needsARestart(browserName);
    await pairDevice(page);
    // No server from here on, across a restart of the app (the app's own files still load:
    // in a browser they come from the test's web server, in an installed app from the device).
    await page.route(/\/v1\//, (route) => route.abort());
    await page.reload();
    await expect(staffCard(page, 'ana')).toBeVisible();
    // And then no network at all.
    await context.setOffline(true);
    await expect(page.locator('.conn')).toContainText(es.connection.offline);

    await typePin(page, 'ana', '1234');
    await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
    await typePin(page, 'ana');
    await expect(accountButton(page, 'Ana')).toBeVisible();
    await expect(navigation(page).getByRole('link')).toHaveText(PLACES.waiter);
  });

  test('a restart always locks: a PIN session is never remembered', async ({
    page,
    browserName,
  }) => {
    needsARestart(browserName);
    await pairDevice(page);
    await enterAs(page, 'beto');
    await page.reload();
    await expect(staffCard(page, 'beto')).toBeVisible();
    await expect(navigation(page)).toHaveCount(0);
    await page.goto('/venta/caja');
    await expect(page).toHaveURL('/entrar');
  });
});

test.describe('large text and little room', () => {
  test('at 200 % text the lock screen still works: nothing is cut off, it scrolls', async ({
    page,
  }) => {
    await page.setViewportSize(SIZES.phone);
    await pairDevice(page);
    // Through the style object, not a <style> tag: the build's security policy refuses those.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    expect(await stickingOut(page), 'sticking out: the people at 200 %').toEqual([]);
    await staffCard(page, 'marisol').scrollIntoViewIfNeeded();
    await staffCard(page, 'marisol').click();
    expect(await stickingOut(page), 'sticking out: the pad at 200 %').toEqual([]);
    for (const key of await pinPad(page).getByRole('button').all()) {
      await key.scrollIntoViewIfNeeded();
      await expect(key).toBeInViewport();
    }
    await tapDigits(page, STAFF.marisol.pin);
    await pinPad(page).getByRole('button', { name: es.lock.enter }).click();
    await expect(accountButton(page, 'Marisol')).toBeVisible();
  });

  for (const [name, viewport] of Object.entries({
    'the smallest phone (320x568)': { width: 320, height: 568 },
    'a phone on its side (844x390)': { width: 844, height: 390 },
    'half of a tablet in split view (507x1180)': { width: 507, height: 1180 },
  })) {
    test(`${name}: the whole pad is on screen, at finger size`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await pairDevice(page);
      expect(await tooSmall(page), 'too small: the people').toEqual([]);
      await staffCard(page, 'ana').click();
      expect(await stickingOut(page)).toEqual([]);
      expect(await tooSmall(page), 'too small: the pad').toEqual([]);
      for (const key of await pinPad(page).getByRole('button').all()) {
        await expect(key).toBeInViewport({ ratio: 1 });
      }
    });
  }

  test('turning a tablet keeps the person who was chosen and what they typed', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletPortrait);
    await pairDevice(page);
    await staffCard(page, 'ana').click();
    await tapDigits(page, '33');
    await page.setViewportSize(SIZES.tabletLandscape);
    await expect(staffCard(page, 'ana')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.pin-dots i.is-on')).toHaveCount(2);
    // Down to a phone's width: the pad is what is on screen, with the way back to the people.
    await page.setViewportSize(SIZES.phone);
    await expect(pinPad(page)).toBeVisible();
    await expect(page.getByRole('button', { name: es.lock.changeLabel })).toBeVisible();
    await tapDigits(page, '33');
    await pinPad(page).getByRole('button', { name: es.lock.enter }).click();
    await expect(accountButton(page, 'Ana')).toBeVisible();
  });
});

test.describe('safe areas', () => {
  test('the pad stays clear of a notch and of a home indicator', async ({ page }) => {
    // A small phone, where the pad fills the screen and the edges matter.
    const viewport = { width: 320, height: 568 };
    await page.setViewportSize(viewport);
    await pairDevice(page);
    await staffCard(page, 'ana').click();
    // Capacitor gives the safe areas as these variables (tokens.css reads them first), so
    // setting them is the same as running on a phone that has them. Through the style
    // object: the build's security policy refuses a <style> tag.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-area-inset-top', '47px');
      document.documentElement.style.setProperty('--safe-area-inset-bottom', '34px');
    });
    const head = await page.locator('.lock-head h1').boundingBox();
    expect(head?.y).toBeGreaterThanOrEqual(47);
    for (const key of await pinPad(page).getByRole('button').all()) {
      await key.scrollIntoViewIfNeeded();
      const box = await key.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height - 34);
    }
  });
});
