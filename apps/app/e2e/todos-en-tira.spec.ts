import { expect, test } from './base';
import { enter, floorDrawn, lockTablet, pairByLink } from './helpers';
import { addWaiter, giveUp, ownTeam } from './team';

/**
 * TM-1948 ("todos-en-tira", proposed, recommended default; waiter loop r81): a waiter who signed
 * in today and holds no table is on a manager's strip of waiter chips, "Pepe · 0", faded, at
 * the end. The test has its own team (`X-Mock-Scope`) and its own device pairing, and gives up
 * the person it adds. Marisol is the manager (PIN 1111).
 */
test('a new waiter with no tables is on the manager strip, "Pepe · 0", last', async ({
  page,
  context,
}) => {
  const scope = await ownTeam(context);
  let pepe: string | null = null;
  try {
    pepe = await addWaiter(page, scope, 'Pepe', '5555');
    await pairByLink(page);

    // Pepe signs in and holds nothing; then the tablet locks.
    await enter(page, 'Pepe', '5555');
    await floorDrawn(page);
    await lockTablet(page);

    // Marisol (manager) sees him on the strip, after every other chip, faded and by first name.
    await enter(page, 'Marisol', '1111');
    await floorDrawn(page);
    const strip = page.getByRole('group', { name: 'Esperas por mesero' });
    await expect(strip).toBeVisible();
    const chips = strip.getByTestId('waiter-chip');
    // A chip's text holds what it shows, then what a screen reader says.
    const idle = chips.filter({ hasText: /^Pepe · 0/ });
    await expect(idle).toHaveCount(1);
    await expect(chips.last()).toContainText('Pepe · 0');
    await expect(idle.locator('[aria-hidden="true"]')).toHaveText('Pepe · 0');
    await expect(idle).toHaveClass(/is-idle/);

    // A tap on it filters to nothing and says so; the same chip again clears it.
    await idle.click();
    await expect(idle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('waiter-no-tables')).toHaveText('Pepe no tiene mesas abiertas');
    await idle.click();
    await expect(page.getByTestId('waiter-no-tables')).toHaveCount(0);
  } finally {
    if (pepe !== null) await giveUp(page, scope, pepe);
  }
});
