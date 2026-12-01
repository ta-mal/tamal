import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect } from '../fixtures';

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
  // On a phone the people give way to the pad once someone is chosen: they are chosen once.
  const card = staffCard(page, who);
  if ((await card.isVisible()) && (await card.getAttribute('aria-pressed')) !== 'true') {
    await card.click();
  }
  await tapDigits(page, pin);
  const enter = pinPad(page).getByRole('button', { name: es.lock.enter });
  if (await enter.isEnabled().catch(() => false)) await enter.click();
}

/** A person gets in with their PIN and the frame is on screen. */
export async function enterAs(page: Page, who: StaffKey): Promise<void> {
  await typePin(page, who);
  await expect(
    page.getByRole('button', { name: `${es.nav.accountOf} ${STAFF[who].name}` }),
  ).toBeVisible();
}

/** Locks the device from the account menu. */
export async function lock(page: Page): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${es.nav.accountOf}`) }).click();
  await page.getByRole('button', { name: es.lock.lockNow }).click();
  await expect(staffCard(page, 'ana')).toBeVisible();
}
