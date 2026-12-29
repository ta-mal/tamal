import { expect, type Page, test } from './base';
import { enter, lockTablet, openOrder, orderOpened, typePin } from './helpers';
import { floorAsAna, makeDishes, openOwnTable, shot, tapFace, ticket, unique } from './r6-helpers';

/**
 * D27 (design 3 and 9): after an idle lock the same person's PIN returns to the screen that was
 * open, and so does the same person's PIN after "Bloquear" (TM-2046); "Soy otra persona" starts
 * from Mesas.
 */

/** The tablet's 3 idle minutes, with no request in flight while the fake clock jumps. */
async function goIdle(page: Page): Promise<void> {
  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  for (let s = 0; s < 190; s += 10) await page.clock.runFor(10_000);
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
}

/** Ana on her own table with one dish added and not sent, on a tablet with a fake clock. */
async function anaMidOrder(page: Page): Promise<{ label: string; dish: string }> {
  await page.clock.install();
  const [dish] = await makeDishes(page, [unique('Retomar')]);
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  await orderOpened(page);
  if (dish === undefined) throw new Error('no dish');
  return { label, dish: await addByName(page, dish) };
}

/** The dish is on the order: in the ticket on a tablet, in the sheet behind the bar on a phone. */
async function expectDish(page: Page, name: string): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) > 720) {
    await expect(ticket(page).getByText(name)).toBeVisible();
    return;
  }
  await openOrder(page);
  await expect(page.locator('.pos-ticket').getByText(name)).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar pedido' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar pedido' })).toHaveCount(0);
}

async function addByName(page: Page, id: string): Promise<string> {
  // The dish made above is found again by the name the helper types.
  const names = await page.request.get(`/v1/menu/items/${id}`, {
    headers: { Authorization: 'Bearer mock-owner' },
  });
  const name = ((await names.json()) as { name: string }).name;
  await tapFace(page, name);
  await expectDish(page, name);
  return name;
}

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`idle lock at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('the same person comes back to the open order, dish and all', async ({ page }) => {
      const { label, dish } = await anaMidOrder(page);
      await goIdle(page);
      await shot(page, `lock-${size.width}`);
      // The lock screen already knows who: one PIN, no name to tap first.
      await expect(page.getByText('Ana, escribe tu PIN para seguir')).toBeVisible();
      await typePin(page, '3333');
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
      await orderOpened(page);
      await expectDish(page, dish);
      await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
    });

    test('"Soy otra persona" starts on Mesas, and nobody else lands on her order', async ({
      page,
    }) => {
      const { label } = await anaMidOrder(page);
      await goIdle(page);
      await page.getByRole('button', { name: 'Soy otra persona' }).click();
      await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
      await enter(page, 'Beto', '2222');
      await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toHaveCount(0);
      // Ana, later, starts from Mesas too: the way back belonged to the first lock only.
      await lockTablet(page);
      await enter(page, 'Ana', '3333');
      await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toHaveCount(0);
    });

    // TM-2046 (proposed, recommended default, waiter loop r107, revises #1245): Bloquear locks at
    // once, with no sheet, and the same person's PIN returns to the open order, draft intact.
    test("Bloquear locks at once and Ana's PIN returns to her open order", async ({ page }) => {
      const { label, dish } = await anaMidOrder(page);
      await lockTablet(page, { sameUser: true });
      await expect(page.getByTestId('leave-sheet')).toHaveCount(0);
      await expect(page.getByText('Ana, escribe tu PIN para seguir')).toBeVisible();
      await typePin(page, '3333');
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
      await orderOpened(page);
      await expectDish(page, dish);
    });

    test('after Bloquear another person lands on Mesas, never on her order', async ({ page }) => {
      const { label } = await anaMidOrder(page);
      await lockTablet(page, { sameUser: true });
      await page.getByRole('button', { name: 'Soy otra persona' }).click();
      await enter(page, 'Beto', '2222');
      await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toHaveCount(0);
      // Ana, after Beto, starts from Mesas: her way back was given up when Beto signed in.
      await lockTablet(page);
      await enter(page, 'Ana', '3333');
      await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
      await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toHaveCount(0);
    });
  });
}
