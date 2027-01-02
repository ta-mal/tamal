import { expect, test } from './base';
import { enter, pairByLink, syncSettled, typePin } from './helpers';
import { navigation } from './shell-helpers';
import { giveUp, locationId, MANAGER, ownTeam } from './team';

/**
 * TM-2312 (waiter loop r164): a manager demotes a person who is signed in on a tablet. At the next
 * sync the tablet ends the session as #1768 does, with "Tu acceso cambió. Pide a un gerente que te
 * ayude.", and keeps their place: their name is already picked, one PIN brings them back with the
 * new role's screens (no Caja). The test has its own team (`X-Mock-Scope`) and gives up the person
 * it added.
 */

const NOTICE = 'Tu acceso cambió. Pide a un gerente que te ayude.';

test('Rene is demoted from manager to waiter while signed in: the next sync signs him out, and his PIN opens the waiter screens', async ({
  page,
  context,
}) => {
  const scope = await ownTeam(context);
  const made = await page.request.post('/v1/staff', {
    headers: { ...MANAGER, ...scope },
    data: {
      display_name: 'Rene',
      role: 'manager',
      location_ids: [await locationId(page)],
      pin: '1515',
    },
  });
  expect(made.status()).toBe(201);
  const rene = (await made.json()) as { id: string; version: number };
  try {
    await pairByLink(page);
    await enter(page, 'Rene', '1515');
    await expect(syncSettled(page)).toBeVisible({ timeout: 30_000 });
    await expect(navigation(page).getByRole('button', { name: 'Caja' })).toBeVisible();

    const changed = await page.request.patch(`/v1/staff/${rene.id}`, {
      headers: { ...MANAGER, ...scope },
      data: { role: 'waiter', version: rene.version },
    });
    expect(changed.status()).toBe(200);
    const changedAt = Date.now();
    await expect(page.getByText(NOTICE)).toBeVisible({ timeout: 15_000 });
    expect(Date.now() - changedAt).toBeLessThan(15_000);
    await expect(navigation(page)).toHaveCount(0);

    // His place is kept: his name is picked, one PIN and he is back, now with a waiter's tabs.
    await expect(page.getByText('Rene, escribe tu PIN para seguir')).toBeVisible();
    await typePin(page, '1515');
    await expect(page.getByRole('heading', { name: 'Hola, Rene' })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: 'Mesas' })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: 'Caja' })).toHaveCount(0);
    await expect(page.getByText(NOTICE)).toHaveCount(0);
  } finally {
    await giveUp(page, scope, rene.id);
  }
});
