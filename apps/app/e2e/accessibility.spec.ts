import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  navigation,
  openTabletAs,
  signInDemo,
  SIZE_NAMES,
  SIZES,
  openPlace,
} from './shell-helpers';
import { enter, floorDrawn, lockTablet, pairByLink } from './helpers';
import { addWaiter, giveUp, ownTeam } from './team';

/**
 * Automated accessibility checks (axe-core) of every kind of screen the shell has, at the four
 * sizes: names and roles, landmarks, heading order, and the contrast of every text against what
 * is behind it (WCAG 2.2 AA plus axe's best practices).
 *
 * A machine finds about a third of the problems people have. What it cannot judge (does the
 * order make sense, is the wording clear) is for the people who review the screens.
 */

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function violationsOf(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  return violations.map(
    ({ id, help, nodes }) =>
      `${id}: ${help}\n  ${nodes.map((node) => node.target.join(' ')).join('\n  ')}`,
  );
}

/**
 * Axe reads the colours the page has at that moment. A control whose state changes as the screen
 * settles (the floor's "Mis mesas" / "Todas" chips swap when the waiter's own table is read, after
 * the first draw) is halfway between two colours until its transition ends, and a CI run measured
 * it there (#1345). So the check waits until every finite transition has ended (at most 5 s).
 */
async function expectNoViolations(page: Page, where: string): Promise<void> {
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter((each) => each.effect?.getComputedTiming().iterations !== Infinity)
          .map((each) => each.finished.catch(() => undefined)),
      ),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]),
  );
  expect(await violationsOf(page), where).toEqual([]);
}

/** One of each kind of screen. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  {
    name: 'a tablet opened by a waiter',
    go: async (page) => {
      await openTabletAs(page, 'Ana', '3333');
      await expect(page.getByText('Con internet', { exact: true })).toBeVisible();
      await expect(navigation(page).getByRole('button', { name: 'Mesas' })).toBeVisible();
      // The floor opens on "Todas" and moves to "Mis mesas" once Ana's own table is read: wait
      // for that, so the chips are not measured while they swap (#1345).
      await expect(page.getByRole('button', { name: 'Mis mesas', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
        { timeout: 30_000 },
      );
    },
  },
  {
    name: 'a tablet opened by the manager',
    go: async (page) => {
      await openTabletAs(page, 'Marisol', '1111');
      // The whole navigation, once the server answered for this PIN.
      await expect(navigation(page).getByRole('button', { name: 'Negocio' })).toBeVisible();
    },
  },
  {
    name: 'the owner on a module with its sections',
    go: async (page) => {
      await signInDemo(page, 'dueño');
      await navigation(page).getByRole('button', { name: 'Reportes' }).click();
      await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
    },
  },
  {
    name: 'the owner pairing a tablet',
    go: async (page) => {
      await signInDemo(page, 'dueño');
      await openPlace(page, 'Dispositivos');
      await expect(page.getByRole('button', { name: 'Crear QR' })).toBeVisible();
    },
  },
  {
    name: 'a module that could not download',
    go: async (page) => {
      await page.route('**/modules/erp/**', (route) => route.abort('internetdisconnected'));
      await signInDemo(page, 'gerente');
      await navigation(page).getByRole('button', { name: 'Reportes' }).click();
      await expect(page.getByRole('button', { name: 'Recargar la app' })).toBeVisible();
    },
  },
];

for (const size of SIZE_NAMES) {
  test.describe(size, () => {
    // No animation: contrast is measured on the final colours, not halfway through a fade.
    test.use({ viewport: SIZES[size], reducedMotion: 'reduce' });

    for (const screen of SCREENS) {
      test(`${screen.name} has no accessibility violation`, async ({ page }) => {
        await screen.go(page);
        await expectNoViolations(page, `${screen.name}, ${size}`);
      });
    }
  });
}

/**
 * The manager's strip of waiter chips holds a waiter who signed in and has no table ("Pepe · 0",
 * faded, TM-1948). Which waiters that is depends on what other specs left on the shared demo team,
 * so the check above met it only now and then (main CI run 53271774887: contrast of the chip's
 * text at tabletPortrait). This one makes the waiter itself, in its own team.
 */
test('the manager strip with a waiter who holds no table has no accessibility violation', async ({
  page,
  context,
}) => {
  await page.setViewportSize(SIZES.tabletPortrait);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const scope = await ownTeam(context);
  let pepe: string | null = null;
  try {
    pepe = await addWaiter(page, scope, 'Pepe', '5555');
    await pairByLink(page);
    await enter(page, 'Pepe', '5555');
    await floorDrawn(page);
    await lockTablet(page);
    await enter(page, 'Marisol', '1111');
    await floorDrawn(page);
    const idle = page
      .getByRole('group', { name: 'Esperas por mesero' })
      .getByTestId('waiter-chip')
      .filter({ hasText: /^Pepe · 0/ });
    await expect(idle).toHaveClass(/is-idle/);
    await expectNoViolations(page, 'the manager strip with an idle waiter, tabletPortrait');
  } finally {
    if (pepe !== null) await giveUp(page, scope, pepe);
  }
});

test('the sheet of more places has no accessibility violation', async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signInDemo(page, 'dueño');
  await navigation(page).getByRole('button', { name: /^Más/ }).click();
  await expect(page.getByRole('dialog', { name: 'Más' })).toBeVisible();
  await expectNoViolations(page, 'more, phone');
});
