import { expect, type Page, test } from './base';
import { goFinance, openAccount, periodSelect, pickPeriod } from './finance-helpers';
import { openPlace, signInDemo } from './shell-helpers';

/**
 * Finanzas keeps the period, the branch and the open account in the address bar (#1122), against the
 * mock API. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
  await page.setViewportSize({ width: 1280, height: 800 });
});

async function goTo(page: Page, name: string): Promise<void> {
  await openPlace(page, name);
}

async function expectView(page: Page, p: string, branch: string): Promise<void> {
  await expect(periodSelect(page).locator('option:checked')).toHaveText(p);
  await expect(page.getByLabel('Sucursal')).toHaveValue(branch);
}

/** The demo session lives in memory: after a reload, sign in again and open Finanzas. */
async function backToFinance(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await goFinance(page);
  await expect(page.locator('.date-row')).toBeVisible();
}

/** Opens Finanzas, picks Mes and the first real branch; returns that branch's id. */
async function pickMesAndBranch(page: Page): Promise<string> {
  await signInDemo(page, 'dueño');
  await goTo(page, 'Finanzas');
  await expect(page.getByTestId('profit')).toBeVisible();
  await pickPeriod(page, 'Este mes');
  const branch = page.getByLabel('Sucursal');
  await branch.selectOption({ index: 1 });
  const id = await branch.inputValue();
  expect(id).not.toBe('');
  const query = new URL(page.url()).searchParams;
  expect(query.get('periodo')).toBe('mes');
  expect(query.get('sucursal')).toBe(id);
  return id;
}

test('reload keeps the period and the branch', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  await page.reload();
  await backToFinance(page);
  await expectView(page, 'Este mes', id);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/finance-url-reload.png` });
});

test('back and forward keep them, the open account included', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  await openAccount(page);
  // leave to another screen and come back by history: the entry's own address kept the choice
  await page.goto('about:blank');
  await page.goBack();
  await backToFinance(page);
  await expect(page.getByTestId('breakdown')).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar' }).click();
  await expectView(page, 'Este mes', id);
});

test('walking the history inside the page follows the address', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  // another entry with another address, then back to the one the screen wrote
  await page.evaluate(() => {
    window.history.pushState(null, '', '/gerente?periodo=dia');
  });
  await page.evaluate(() => {
    window.history.back();
  });
  await expectView(page, 'Este mes', id);
  await page.evaluate(() => {
    window.history.forward();
  });
  await expectView(page, 'Hoy', '');
});

test('leaving Finanzas and coming back keeps them', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  await goTo(page, 'Reportes');
  await expect(page.getByRole('heading', { name: 'Reportes' }).first()).toBeVisible();
  await goTo(page, 'Finanzas');
  await expect(page.getByTestId('profit')).toBeVisible();
  await expectView(page, 'Este mes', id);
});

test('an invalid value falls back to this week and Todas without an error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/gerente?periodo=trimestre&sucursal=no-existe&vista=otra');
  await backToFinance(page);
  await expectView(page, 'Esta semana', '');
  await expect(page.getByRole('tab', { name: 'Resumen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reload keeps the chosen dates and what they are compared with', async ({ page }) => {
  await signInDemo(page, 'dueño');
  await goTo(page, 'Finanzas');
  await page.getByLabel('Desde', { exact: true }).fill('2026-11-02');
  await page.getByLabel('Hasta', { exact: true }).fill('2026-11-29');
  await page.getByRole('button', { name: 'Comparar', exact: true }).click();
  await page.getByLabel('Comparar desde').fill('2026-10-01');
  await page.getByLabel('Comparar hasta').fill('2026-10-31');
  expect(new URL(page.url()).search).toBe(
    '?periodo=fechas&desde=2026-11-02&hasta=2026-11-29&comparar=otras&contra=2026-10-01&contrahasta=2026-10-31',
  );
  await page.reload();
  await backToFinance(page);
  await expectView(page, 'Elegir fechas', '');
  await expect(page.getByLabel('Desde', { exact: true })).toHaveValue('2026-11-02');
  await expect(page.getByLabel('Hasta', { exact: true })).toHaveValue('2026-11-29');
  await expect(page.getByLabel('Comparar desde')).toHaveValue('2026-10-01');
  await expect(page.getByLabel('Comparar hasta')).toHaveValue('2026-10-31');
  // off again, nothing of it stays in the address
  await page.getByRole('button', { name: 'Quitar comparación' }).click();
  expect(new URL(page.url()).search).toBe('?periodo=fechas&desde=2026-11-02&hasta=2026-11-29');
});

test('an old link with only the start of the other dates still compares as many days', async ({
  page,
}) => {
  await page.goto(
    '/gerente?periodo=fechas&desde=2026-11-01&hasta=2026-11-15&comparar=otras&contra=2024-11-01',
  );
  await backToFinance(page);
  await expect(page.getByLabel('Comparar desde')).toHaveValue('2024-11-01');
  await expect(page.getByLabel('Comparar hasta')).toHaveValue('2024-11-15');
});

test('dates that cannot be asked for compare nothing', async ({ page }) => {
  await page.goto('/gerente?periodo=mes-pasado&comparar=otras&contra=2027-01-01');
  await backToFinance(page);
  await expectView(page, 'Mes pasado', '');
  await expect(page.getByRole('button', { name: 'Comparar', exact: true })).toBeVisible();
});
