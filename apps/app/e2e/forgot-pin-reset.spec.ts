import { expect, type Page, test } from './base';
import { lockTablet, pairByLink, syncSettled, typePin } from './helpers';
import { addWaiter, giveUp, ownTeam, person } from './team';

/**
 * #1990 "pin-cuenta" (proposed, recommended default, waiter loop r97): a waiter who forgot her PIN
 * is locked out; "Pide a un gerente" opens the manager's own account sign-in on the tablet, then
 * the people that account may change here (her first), then the new PIN twice. Saving clears her
 * wrong-PIN count, ends the manager's session and puts her back on the pad. The test adds its own
 * person in its own `X-Mock-Scope` (the mock never keeps a demo person's new PIN) and gives her up
 * at the end, even on a failure.
 */

test.use({ viewport: { width: 1024, height: 768 } });

const OLD_PIN = '7172';
const NEW_PIN = '8283';

/** One wrong PIN, and the settled answer before the next is typed. */
async function wrongPin(page: Page, left: number): Promise<void> {
  await typePin(page, '0000');
  if (left > 0) {
    const tries = left === 1 ? 'Te queda 1 intento.' : `Te quedan ${left} intentos.`;
    await expect(page.getByText(`PIN incorrecto. ${tries}`)).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
  }
}

test.describe('a forgotten PIN is replaced on the tablet by a manager (#1990)', () => {
  test('Lupe is locked out, a manager signs in, gives her a new PIN, and the session ends', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const lupe = await addWaiter(page, scope, 'Lupe', OLD_PIN);
    const staffReads: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'GET' && new URL(r.url()).pathname === '/v1/staff') {
        staffReads.push(r.url());
      }
    });
    const whoTitle = page.getByRole('heading', { name: '¿A quién le pones un PIN nuevo?' });
    try {
      await pairByLink(page);
      await expect(person(page, 'Lupe')).toBeVisible({ timeout: 15_000 });
      await person(page, 'Lupe').click();
      await expect(page.getByText('Hola, Lupe. Escribe tu PIN.')).toBeVisible();
      for (let left = 4; left >= 0; left -= 1) await wrongPin(page, left);
      await expect(page.getByText('Espera 1 min o pide a un gerente un PIN nuevo.')).toBeVisible();

      // 1 tap: "Pide a un gerente", on screen with no scroll on the 1024x768 tablet.
      const ask = page.getByRole('button', { name: 'Pide a un gerente' });
      await expect(ask).toBeInViewport();
      await ask.click();

      // The manager's own account first; nothing of the team shows before it.
      await expect(page.getByRole('heading', { name: 'Entrar en modo de prueba' })).toBeVisible();
      await expect(whoTitle).toHaveCount(0);
      expect(staffReads).toEqual([]);
      await page.getByRole('button', { name: 'Probar como gerente' }).click();

      // Lupe is first and already picked: only the PIN twice and "Guardar PIN" are left.
      await expect(whoTitle).toBeVisible();
      const first = page.locator('.people .person').first();
      await expect(first).toHaveAccessibleName(/^Lupe /);
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { name: 'PIN de Lupe' })).toBeVisible();
      const pin = page.getByLabel('PIN nuevo (4 a 6 números)');
      const again = page.getByLabel('Repite el PIN');
      for (const box of [pin, again]) {
        await expect(box).toHaveAttribute('type', 'password');
        await expect(box).toHaveAttribute('inputmode', 'numeric');
      }
      await pin.fill(NEW_PIN);
      await again.fill(NEW_PIN);
      const save = page.getByRole('button', { name: 'Guardar PIN' });
      await expect(save).toBeInViewport();
      const saved = page.waitForResponse(
        (r) =>
          r.request().method() === 'PUT' &&
          /^\/v1\/staff\/[^/]+\/pin$/.test(new URL(r.url()).pathname),
      );
      await save.click();
      expect((await saved).status()).toBe(204);

      // Back on the lock screen: Lupe picked, no wait, a short notice that shows no PIN.
      await expect(page.getByText('Listo. Lupe ya puede entrar con su PIN nuevo.')).toBeVisible();
      await expect(page.getByText('Hola, Lupe. Escribe tu PIN.')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Pide a un gerente' })).toHaveCount(0);

      // Nothing of the manager's session stays on the tablet.
      const kept = await page.evaluate(() =>
        [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) =>
          k.startsWith('tamal.manager'),
        ),
      );
      expect(kept).toEqual([]);

      // Lupe enters with her new PIN.
      await typePin(page, NEW_PIN);
      await expect(page.getByRole('heading', { name: 'Hola, Lupe', exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(syncSettled(page)).toBeVisible({ timeout: 30_000 });

      // Locked out again later: the flow asks for the manager's account again, not the team.
      await lockTablet(page);
      await person(page, 'Lupe').click();
      await expect(page.getByText('Hola, Lupe. Escribe tu PIN.')).toBeVisible();
      await wrongPin(page, 4);
      await wrongPin(page, 3);
      await page.getByRole('button', { name: 'Pide a un gerente' }).click();
      await expect(page.getByRole('heading', { name: 'Entrar en modo de prueba' })).toBeVisible();
      await expect(whoTitle).toHaveCount(0);
      await page.getByRole('button', { name: 'Cancelar' }).click();
      await expect(page.getByText('Hola, Lupe. Escribe tu PIN.')).toBeVisible();
    } finally {
      await giveUp(page, scope, lupe);
    }
  });
});
