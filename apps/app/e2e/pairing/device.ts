import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { test as base, expect } from '../fixtures';

/**
 * Chromium keeps the app's database in a file, as an installed app does. The test browser
 * for the iPhone's engine (Playwright's WebKit) has no file storage: the database there is in
 * memory, and the app refuses to pair a device on one. These tests ask it to accept that, so
 * the lock screen is tested in that engine too; what needs the database to survive a restart
 * is skipped there (`needsARestart`), as `local-data.spec.ts` does.
 */
export const test = base.extend({
  page: async ({ page, browserName }, run) => {
    if (browserName === 'webkit') {
      await page.addInitScript(() => {
        localStorage.setItem('tamal.testVolatileDatabase', '1');
      });
    }
    await run(page);
  },
});

/** Skips a test that restarts the app, in the engine whose database does not survive it. */
export function needsARestart(browserName: string): void {
  test.skip(
    browserName === 'webkit',
    "Playwright's WebKit keeps the database in memory: nothing survives a restart there",
  );
}

/**
 * A paired device, in a browser test (#141).
 *
 * The mock API pairs with any six digits and accepts any device token, so the happy path is
 * the real one: the app trades the code, stores its credential, takes the snapshot and shows
 * the lock screen. What the mock cannot say (a wrong code, a device that was un-paired) is
 * said by the test in the server's place, with the contract's own error body.
 */

/** The people of the demo restaurant and their PINs (`apps/mock-api`, `demo.py`). */
export const STAFF = {
  marisol: { name: 'Marisol', pin: '1111', role: 'manager' },
  beto: { name: 'Beto', pin: '2222', role: 'cashier' },
  ana: { name: 'Ana', pin: '3333', role: 'waiter' },
  chuy: { name: 'Chuy', pin: '4444', role: 'kitchen' },
} as const;

export type StaffKey = keyof typeof STAFF;

/** Any six digits pair with the mock. */
export const CODE = '482913';
export const DEVICE_NAME = 'Caja de prueba';

/** The contract's error body, as the server would answer it. */
export function apiError(status: number, code: string, messageEs: string) {
  return {
    status,
    contentType: 'application/json',
    // The mock answers CORS for the app's own address; an answer made here must too.
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify({
      error: { code, message: code, message_es: messageEs, details: [], request_id: 'test' },
    }),
  };
}

/** Types the code and the name on the pairing screen and presses "Vincular". */
export async function typeCode(page: Page, code: string = CODE, name: string = DEVICE_NAME) {
  await page.getByLabel(es.pairing.codeLabel).fill(code);
  await page.getByLabel(es.pairing.nameLabel).fill(name);
  await page.getByRole('button', { name: es.pairing.submit }).click();
}

/** Pairs the device against the mock and stops at "ready", before the lock screen. */
export async function pairUntilReady(page: Page): Promise<void> {
  await page.goto('/vincular');
  await typeCode(page);
  await expect(page.getByRole('heading', { level: 1, name: es.pairing.readyTitle })).toBeVisible();
}

/** Pairs the device and leaves it on its lock screen, with the demo people to choose from. */
export async function pairDevice(page: Page): Promise<void> {
  await pairUntilReady(page);
  await page.getByRole('button', { name: es.pairing.continue }).click();
  await expect(staffCard(page, 'ana')).toBeVisible();
}

export function staffCard(page: Page, who: StaffKey) {
  return page
    .getByRole('list', { name: es.lock.staffLabel })
    .getByRole('button', { name: new RegExp(`^${STAFF[who].name}`) });
}

export function pinPad(page: Page) {
  return page.getByRole('group', { name: es.lock.padLabel });
}

/** The line under the dots: what to do, or what went wrong. (A copy of it is spoken, unseen.) */
export function pinMessage(page: Page) {
  return page.locator('.pin-msg');
}

/** Taps the digits on the pad. Does not press "Entrar". */
export async function tapDigits(page: Page, digits: string): Promise<void> {
  for (const digit of digits) {
    await pinPad(page).getByRole('button', { name: digit, exact: true }).click();
  }
}

/**
 * Chooses a person and types a PIN on the pad, pressing "Entrar" when the pad is waiting for
 * it (the first time a person gets in, the device does not know how long their PIN is).
 */
export async function typePin(page: Page, who: StaffKey, pin: string = STAFF[who].pin) {
  // The lock screen is on (a check of what is visible does not wait for it by itself).
  await page.locator('.lock-card').waitFor();
  // On a phone the people give way to the pad once someone is chosen: they are chosen once.
  const card = staffCard(page, who);
  if ((await card.isVisible()) && (await card.getAttribute('aria-pressed')) !== 'true') {
    await card.click();
  }
  await tapDigits(page, pin);
  const enter = pinPad(page).getByRole('button', { name: es.lock.enter });
  // Not there any more (the pad entered by itself and the person is in) is a "no", at once.
  if (await enter.isEnabled({ timeout: 500 }).catch(() => false)) await enter.click();
}

/** A person gets in with their PIN and the frame is on screen. */
export async function enterAs(page: Page, who: StaffKey): Promise<void> {
  await typePin(page, who);
  await expect(
    page.getByRole('button', { name: `${es.nav.accountOf} ${STAFF[who].name}` }),
  ).toBeVisible();
}

/** The account button of whoever is signed in. */
export function accountButton(page: Page) {
  return page.getByRole('button', { name: new RegExp(`^${es.nav.accountOf}`) });
}

/**
 * Opens the device check from the account menu. Not `page.goto`: loading an address is a
 * restart of the app, and a restart locks a PIN session.
 */
export async function openDiagnostics(page: Page): Promise<void> {
  await accountButton(page).click();
  await page.getByRole('link', { name: es.account.diagnostics }).click();
  await expect(page).toHaveURL('/diagnostico');
}

/** Locks the device from the account menu. */
export async function lock(page: Page): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${es.nav.accountOf}`) }).click();
  await page.getByRole('button', { name: es.lock.lockNow }).click();
  await expect(staffCard(page, 'ana')).toBeVisible();
}

/** The server, played by the test, tells this device it is no longer paired. */
export async function unpairOnTheServer(page: Page): Promise<void> {
  await page.route(/\/v1\/pos\//, (route) =>
    route.fulfill(apiError(401, 'unauthenticated', 'Este dispositivo no está vinculado.')),
  );
  // The app comes back to the front (a tablet waking up): it syncs now, not in five seconds.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

// ---- the rules that hold at every size (the same checks as `frame.spec.ts`) -------------------

const TAP = 48;

/** Everything a finger or a keyboard can act on that is on screen, smaller than a finger. */
export async function tooSmall(page: Page): Promise<string[]> {
  return page.evaluate((tap) => {
    const selector = 'a[href], button, input, select, textarea, summary, [role="button"]';
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width < tap - 0.5 || box.height < tap - 0.5)
      .map(
        ({ element, box }) =>
          `${element.tagName.toLowerCase()}.${element.className} "${element.innerText.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}`,
      );
  }, TAP);
}

/** Anything on screen that sticks out of the app to the right or to the left. */
export async function stickingOut(page: Page): Promise<string[]> {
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
