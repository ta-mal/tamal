import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, signInAs, SIZE_NAMES, SIZES } from '../fixtures';
import {
  accountButton,
  apiError,
  enterAs,
  pairDevice,
  pairUntilReady,
  pinMessage,
  staffCard,
  tapDigits,
  test,
  typeCode,
  typePin,
  unpairOnTheServer,
} from './device';

/**
 * Automated accessibility checks (axe-core: WCAG 2.2 AA and best practices) of every screen
 * of pairing and of the lock, at the four sizes and in both themes: names and roles,
 * landmarks, heading order, and the contrast of every text, also the red of a wrong PIN and
 * the faded keys of a pad that is waiting.
 *
 * What a machine cannot judge (does VoiceOver say the right thing while a PIN is typed) is a
 * check by hand: docs/tamal/08-pairing-and-login.md, section 9.
 */

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function expectNoViolations(page: Page, where: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  const summary = violations.map(
    ({ id, help, nodes }) =>
      `${id}: ${help}\n  ${nodes.map((node) => node.target.join(' ')).join('\n  ')}`,
  );
  expect(summary, where).toEqual([]);
}

/** One of each screen and state. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: 'the pairing code',
    go: async (page) => {
      await page.goto('/vincular');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.getByLabel(es.pairing.codeLabel).fill('4829');
    },
  },
  {
    name: 'a code that was refused',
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
    name: 'the first download, in progress',
    go: async (page) => {
      await page.route(/\/v1\/pos\/snapshot/, () => undefined);
      await page.goto('/vincular');
      await typeCode(page);
      await expect(page.getByText(es.pairing.stepDownloadBusy)).toBeVisible();
    },
  },
  {
    name: 'the first download, with no network',
    go: async (page) => {
      await page.route(/\/v1\/pos\/snapshot/, (route) => route.abort());
      await page.goto('/vincular');
      await typeCode(page);
      await expect(page.getByText(es.pairing.waitingNetwork)).toBeVisible();
    },
  },
  { name: 'ready', go: pairUntilReady },
  { name: 'the lock screen: who are you', go: pairDevice },
  {
    name: 'the PIN pad, with digits typed',
    go: async (page) => {
      await pairDevice(page);
      await staffCard(page, 'ana').click();
      await tapDigits(page, '33');
    },
  },
  {
    name: 'a wrong PIN',
    go: async (page) => {
      await pairDevice(page);
      await typePin(page, 'ana', '9999');
      await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
    },
  },
  {
    name: 'too many wrong PINs: waiting',
    go: async (page) => {
      await pairDevice(page);
      for (let attempt = 1; attempt <= 5; attempt += 1) await typePin(page, 'ana', '9999');
      await expect(pinMessage(page)).toHaveText(/Demasiados intentos/);
    },
  },
  {
    name: 'the account menu of a PIN session',
    go: async (page) => {
      await pairDevice(page);
      await enterAs(page, 'marisol');
      await accountButton(page).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    },
  },
  {
    name: 'a device that was un-paired',
    go: async (page) => {
      await pairDevice(page);
      await unpairOnTheServer(page);
      await expect(
        page.getByRole('heading', { level: 1, name: es.pairing.revokedTitle }),
      ).toBeVisible({ timeout: 15_000 });
    },
  },
  {
    name: 'the paired devices of the restaurant',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/dispositivos/vinculados');
      await expect(page.getByRole('button', { name: es.pairedDevices.add })).toBeVisible();
      await expect(page.getByRole('list', { name: es.pairedDevices.listLabel })).toBeVisible();
    },
  },
  {
    name: 'the code a manager reads out',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/dispositivos/vinculados');
      await page.getByRole('button', { name: es.pairedDevices.add }).click();
      await page.getByRole('button', { name: es.pairedDevices.generate }).click();
      await expect(page.locator('.pair-code-digits')).toBeVisible();
    },
  },
  {
    name: 'un-pairing a device: the question',
    go: async (page) => {
      await signInAs(page, 'owner');
      await page.goto('/dispositivos/vinculados');
      await page
        .getByRole('list', { name: es.pairedDevices.listLabel })
        .getByRole('button')
        .first()
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
    },
  },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      // No animation: contrast is measured on the final colours, not halfway through a fade.
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const screen of SCREENS) {
        test(`${screen.name} has no accessibility violation`, async ({ page }) => {
          await screen.go(page);
          await expectNoViolations(page, `${screen.name}, ${size}, ${colorScheme}`);
        });
      }
    });
  }
}

test.describe('small and short screens', () => {
  for (const [name, viewport] of Object.entries({
    'the smallest phone': { width: 320, height: 568 },
    'a phone on its side': { width: 844, height: 390 },
  })) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${name}: the pad and a wrong PIN have no violation (${colorScheme})`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await pairDevice(page);
        await expectNoViolations(page, `the people, ${name}, ${colorScheme}`);
        await typePin(page, 'ana', '9999');
        await expect(pinMessage(page)).toHaveText(es.lock.wrong(4));
        await expectNoViolations(page, `a wrong PIN, ${name}, ${colorScheme}`);
      });
    }
  }
});
