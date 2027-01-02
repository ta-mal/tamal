import { expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2258 (proposed, "fondo-corregir", waiter loop r151): a manager who opened the drawer with
 * $50.00 (meant $500.00) corrects it on Caja: "Corregir", the amount, "Guardar" ("Error de
 * captura" already picked), 3 touches. It is no cash movement (the list stays empty); Caja reads
 * "Fondo inicial $500.00 (antes $50.00, corrigió Marisol)", and a close counting one $500 bill
 * has no difference, on the tablet's corte and on the server's. Marisol is the manager (PIN
 * 1111). The tablet is its own (the demo code pairs a new device) and pushes, so its shift
 * reaches the shared mock; the test closes that drawer, so no open drawer is left behind.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

/** The ids of the shifts this page pushed with a float correction. */
function correctedShifts(page: Page): Set<string> {
  const ids = new Set<string>();
  page.on('request', (request) => {
    if (!request.url().endsWith('/v1/pos/sync/push')) return;
    const body = request.postDataJSON() as {
      shifts?: { id: string; float_corrections?: unknown[] }[];
    } | null;
    for (const shift of body?.shifts ?? []) {
      if ((shift.float_corrections ?? []).length > 0) ids.add(shift.id);
    }
  });
  return ids;
}

test('a manager corrects a $50 float to $500 and the corte has no false Sobra', async ({
  page,
}) => {
  const pushed = correctedShifts(page);
  await pairByLink(page);
  await enter(page, 'Marisol', '1111');
  await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
  await page.getByLabel('Fondo de caja').fill('50');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  const opened = page.getByTestId('cash-opened');
  await expect(opened).toHaveText(/^Fondo inicial \$50\.00 · abrió Marisol/);

  // 3 touches: Corregir, type the amount, Guardar ("Error de captura" is already picked)
  await opened.getByRole('button', { name: 'Corregir', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Corregir fondo' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Error de captura' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(sheet.getByText('Gerente que autoriza')).toHaveCount(0); // a manager needs no PIN
  await sheet.getByLabel('Fondo de caja').fill('500');
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet).toBeHidden();

  await expect(opened).toHaveText(
    /^Fondo inicial \$500\.00 \(antes \$50\.00, corrigió Marisol\) · abrió Marisol/,
  );
  await expect(page.getByTestId('cash-now')).toContainText('$500.00');
  // no cash movement was written: the list has no row, and no "Entrada" for $450.00
  await expect(page.getByTestId('cash-row')).toHaveCount(0);
  await expect(page.locator('.cash')).not.toContainText('$450.00');

  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const count = page.getByRole('dialog', { name: 'Contar el cajón' });
  await expect(count).toBeVisible(); // the suite answers "Cerrar de todos modos" by itself
  await count.getByLabel('Cuántos $500.00').fill('1');
  await expect(count.getByTestId('counted-total')).toContainText('$500.00');
  await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

  await expect(page.getByTestId('result-expected')).toHaveText('$500.00');
  await expect(page.getByTestId('result-counted')).toHaveText('$500.00');
  await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');
  const ticket = page.getByTestId('cash-ticket');
  // the paper's 32 columns wrap the line; a code page with no arrow prints it as "->"
  await expect(ticket).toContainText(
    /Fondo corregido: \$50\.00\s+(?:->|→)\s+\$500\.00\s+·\s+Marisol\s+·\s+Error\s+de\s+captura/,
  );
  await expect(ticket).toContainText(/Fondo inicial\s+\$500\.00/);
  await expect(ticket).toContainText('Sin diferencia');
  await expect(ticket).not.toContainText('Sobrante');

  // The close is on the server once the recount button comes on (#1019): the server's corte
  // sums from the corrected float too, and names the correction
  await expect(page.getByRole('button', { name: 'Volver a contar el cajón' })).toBeEnabled({
    timeout: 40_000,
  });
  expect(pushed.size).toBe(1);
  const [shiftId] = [...pushed];
  const answer = await page.request.get(`/v1/shifts/${shiftId ?? ''}`, { headers: OWNER });
  expect(answer.ok()).toBe(true);
  const report = (await answer.json()) as {
    opening_float: number;
    expected_cash: number;
    difference: number | null;
    float_corrected_from: number | null;
    float_correction: { opening_float: number; reason: string; flags?: string[] } | null;
    shift: { opening_float: number; flags?: string[] };
  };
  expect(report.opening_float).toBe(50000);
  expect(report.expected_cash).toBe(50000);
  expect(report.difference).toBe(0);
  expect(report.float_corrected_from).toBe(5000);
  expect(report.float_correction).toMatchObject({
    opening_float: 50000,
    reason: 'Error de captura',
  });
  expect(report.float_correction?.flags ?? []).toEqual([]);
  expect(report.shift.opening_float).toBe(5000);
  expect(report.shift.flags ?? []).toContain('float_corrected');
});
