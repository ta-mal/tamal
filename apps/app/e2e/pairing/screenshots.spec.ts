import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, signInAs, SIZES } from '../fixtures';
import {
  apiError,
  enterAs,
  pairDevice,
  pairUntilReady,
  pinMessage,
  pinPad,
  staffCard,
  tapDigits,
  test,
  typeCode,
  typePin,
} from './device';

/**
 * Pictures of pairing and of the lock screen, for people to look at: a phone, a small phone,
 * a phone on its side, a tablet both ways and a desktop, in light and dark. CI keeps them
 * with the shell's ("app-shell-screenshots"). Not a comparison against saved images.
 *
 * `TAMAL_PAIRING_SHOTS` sends them to another folder.
 */

const OUT = process.env.TAMAL_PAIRING_SHOTS ?? path.join(import.meta.dirname, '..', '.screenshots');
mkdirSync(OUT, { recursive: true });

const SHOT_SIZES = {
  ...SIZES,
  smallPhone: { width: 320, height: 568 },
  phoneLandscape: { width: 844, height: 390 },
  wide: { width: 1920, height: 1080 },
} as const;

const SHOTS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: '01-pairing', go: (page) => page.goto('/vincular').then(() => undefined) },
  {
    name: '02-pairing-wrong-code',
    go: async (page) => {
      await page.route(/\/v1\/devices\/pair$/, (route) =>
        route.fulfill(apiError(404, 'not_found', 'No lo encontramos.')),
      );
      await page.goto('/vincular');
      await typeCode(page, '000000');
      await expect(page.getByText(es.pairing.errors.invalidCode)).toBeVisible();
    },
  },
  {
    name: '03-snapshot-progress',
    go: async (page) => {
      // The snapshot is on its way and does not arrive while the picture is taken.
      await page.route(/\/v1\/pos\/snapshot/, () => undefined);
      await page.goto('/vincular');
      await typeCode(page);
      await expect(page.getByText(es.pairing.stepDownloadBusy)).toBeVisible();
    },
  },
  {
    name: '04-snapshot-no-network',
    go: async (page) => {
      await page.route(/\/v1\/pos\/snapshot/, (route) => route.abort());
      await page.goto('/vincular');
      await typeCode(page);
      await expect(page.getByText(es.pairing.waitingNetwork)).toBeVisible();
    },
  },
  { name: '05-ready', go: pairUntilReady },
  { name: '06-staff-picker', go: pairDevice },
  {
    name: '07-pin-pad',
    go: async (page) => {
      await pairDevice(page);
      await staffCard(page, 'ana').click();
      await tapDigits(page, '33');
    },
  },
  {
    name: '08-wrong-pin',
    go: async (page) => {
      await pairDevice(page);
      await typePin(page, 'ana', '9999');
      await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
    },
  },
  {
    name: '09-locked-out',
    go: async (page) => {
      await pairDevice(page);
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await typePin(page, 'ana', '9999');
        if (attempt < 5) await expect(pinMessage(page)).toHaveText(es.lock.wrong(5 - attempt));
      }
      await expect(pinMessage(page)).toHaveText(/Demasiados intentos/);
      await expect(pinPad(page).getByRole('button', { name: '5', exact: true })).toBeDisabled();
    },
  },
  {
    name: '10-waiter-in',
    go: async (page) => {
      await pairDevice(page);
      await enterAs(page, 'ana');
    },
  },
  {
    name: '11-account-menu',
    go: async (page) => {
      await pairDevice(page);
      await enterAs(page, 'marisol');
      await page.getByRole('button', { name: new RegExp(`^${es.nav.accountOf}`) }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    },
  },
  {
    name: '12-unpaired-by-manager',
    go: async (page) => {
      await pairDevice(page);
      await page.route(/\/v1\/pos\//, (route) =>
        route.fulfill(apiError(401, 'unauthenticated', 'Este dispositivo no está vinculado.')),
      );
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(
        page.getByRole('heading', { level: 1, name: es.pairing.revokedTitle }),
      ).toBeVisible({ timeout: 15_000 });
    },
  },
  {
    name: '13-paired-devices',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/dispositivos/vinculados');
      await expect(page.getByRole('list', { name: es.pairedDevices.listLabel })).toBeVisible();
    },
  },
  {
    name: '14-code-for-a-new-device',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/dispositivos/vinculados');
      await page.getByRole('button', { name: es.pairedDevices.add }).click();
      await page.getByRole('button', { name: es.pairedDevices.generate }).click();
      await expect(page.locator('.pair-code-digits')).toBeVisible();
    },
  },
];

for (const [size, viewport] of Object.entries(SHOT_SIZES)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme, reducedMotion: 'reduce' });

      for (const shot of SHOTS) {
        test(shot.name, async ({ page }) => {
          await shot.go(page);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          // The pointer is wherever the last click left it: move it off the content.
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: path.join(OUT, `pairing-${size}-${colorScheme}-${shot.name}.png`),
          });
        });
      }
    });
  }
}
