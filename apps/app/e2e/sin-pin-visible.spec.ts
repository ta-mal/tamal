import type { Locator } from '@playwright/test';
import { expect, test } from './base';
import { enter, lockTablet, pairByLink } from './helpers';
import { pinLeaks } from './pin-leak';
import { navigation, signInDemo } from './shell-helpers';
import { giveUp, ownTeam, person } from './team';

/**
 * #1884 ("sin-pin-visible", proposed, recommended default; waiter loop r63): a person added with
 * no PIN is named in a manager's Caja ("Sin PIN, no puede entrar"), "Actualizar" on "¿Quién
 * eres?" counts them, Personal says what "Sin PIN" means, and once Laura sets the PIN the person
 * is on "¿Quién eres?". Marisol is the manager (PIN 1111). The test has its own team
 * (`X-Mock-Scope`) and gives up the person it adds. No PIN value is ever sent to the tablet.
 */
const PIN = '48151';

test.describe('the PIN leak check (TM-2006)', () => {
  const noise = JSON.stringify({
    id: '01a2bfba-4815-4815-8a87-a48151925750',
    hex: 'ab48151cd',
    at: '2026-12-29T02:56:08.148151Z',
    frac: '2026-12-29T02:56:08.48151Z',
    n: 1481510,
  });

  test('the old substring check fails on ids and timestamps, the whole-token check does not', () => {
    expect(noise).toContain(PIN);
    expect(pinLeaks([noise], PIN)).toEqual([]);
  });

  test('a real leak is still found, whatever its shape', () => {
    expect(pinLeaks([JSON.stringify({ pin: '48151' })], PIN)).toHaveLength(1);
    expect(pinLeaks([JSON.stringify({ staff: [{ pin: 48151 }] })], PIN)).toHaveLength(1);
    expect(pinLeaks([JSON.stringify({ note: 'PIN 48151.' })], PIN)).toHaveLength(1);
    expect(pinLeaks([JSON.stringify({ '48151': 'x' })], PIN)).toHaveLength(1);
    expect(pinLeaks(['pin=48151&x=1', `[${noise},"48151"]`], PIN)).toHaveLength(2);
  });
});

test.describe('a person with no PIN is visible to a manager (#1884)', () => {
  test('Laura adds a waiter with no PIN, sees him flagged, sets the PIN and he is on "¿Quién eres?"', async ({
    page,
    context,
  }) => {
    const scope = await ownTeam(context);
    const toTablet: string[] = [];
    page.on('response', (r) => {
      if (new URL(r.url()).pathname.startsWith('/v1/')) {
        void r.text().then(
          (t) => toTablet.push(t),
          () => undefined,
        );
      }
    });
    let pepe: string | null = null;
    try {
      await pairByLink(page);
      await expect(person(page, 'Marisol')).toBeVisible();
      await enter(page, 'Marisol', '1111');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await expect(page.getByTestId('cash-no-pin')).toHaveCount(0);

      // Laura, on her own phone: Personal, Equipo, "Agregar persona" with no PIN.
      const laura = await context.newPage();
      await signInDemo(laura, 'gerente');
      await navigation(laura).getByRole('button', { name: 'Personal' }).click();
      await laura.getByRole('button', { name: 'Equipo', exact: true }).click();
      await expect(laura.getByText('Cargando el equipo…')).toHaveCount(0);
      const form = laura.getByRole('form', { name: 'Agregar persona' });
      await form.getByLabel('Nombre').fill('Pepe');
      await form.getByLabel('Rol').selectOption({ label: 'Mesero' });
      const made = laura.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/staff',
      );
      await form.getByRole('button', { name: 'Agregar persona' }).click();
      const answer = await made;
      expect(answer.status()).toBe(201);
      pepe = ((await answer.json()) as { id: string }).id;
      const row: Locator = laura.locator('li', { hasText: 'Pepe' });
      await expect(row).toContainText('Sin PIN');
      await expect(row).toContainText('No puede entrar a la tablet sin un PIN.');

      // The tablet's Caja names him within seconds, and says what to do.
      const flagged = page.getByTestId('cash-no-pin');
      await expect(flagged).toHaveText(
        'Sin PIN, no puede entrar: Pepe. Un gerente le pone el PIN en Personal.',
        { timeout: 15_000 },
      );

      // "¿Quién eres?" does not list him, and "Actualizar" says why.
      await lockTablet(page);
      await expect(person(page, 'Pepe')).toHaveCount(0);
      await page.getByRole('button', { name: '¿No apareces? Actualizar' }).click();
      await expect(
        page.getByText(
          /^Lista al día\. \d+ persona(s)? sin PIN no aparec(e|en): pide a un gerente/,
        ),
      ).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText('Pepe')).toHaveCount(0);

      // Laura sets his PIN; he appears on "¿Quién eres?" with no tap on the tablet.
      await row.getByRole('button', { name: 'Poner PIN a Pepe' }).click();
      const pin = laura.getByRole('form', { name: 'PIN de Pepe' });
      await pin.getByLabel('PIN nuevo (4 a 6 números)').fill(PIN);
      await pin.getByLabel('Repite el PIN').fill(PIN);
      await pin.getByRole('button', { name: 'Guardar PIN' }).click();
      await expect(row).toContainText('Con PIN');
      await expect(person(page, 'Pepe')).toBeVisible({ timeout: 15_000 });

      // No PIN value ever reached the tablet.
      // (A whole-token search: a random id or a timestamp that holds the same digits is not a leak, TM-2006.)
      expect(pinLeaks(toTablet, PIN)).toEqual([]);
    } finally {
      if (pepe !== null) await giveUp(page, scope, pepe);
    }
  });
});
