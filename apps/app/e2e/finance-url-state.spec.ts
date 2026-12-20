import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Finanzas keeps the period, the branch and the tab in the address bar (#1122), against the
 * mock API. Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
  await page.setViewportSize({ width: 1280, height: 800 });
});

async function goTo(page: Page, name: string): Promise<void> {
  const direct = navigation(page).getByRole('button', { name, exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
    return;
  }
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await page
    .getByRole('dialog', { name: 'Más secciones' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
}

const VALUES: Record<string, string> = { Día: 'day', Semana: 'week', Mes: 'month' };
const pickPeriod = (page: Page, name: string) =>
  page.getByLabel('Periodo').selectOption({ label: name });

async function expectView(page: Page, p: string, branch: string): Promise<void> {
  await expect(page.getByLabel('Periodo')).toHaveValue(VALUES[p] ?? p);
  await expect(page.getByLabel('Sucursal')).toHaveValue(branch);
}

/** The demo session lives in memory: after a reload, sign in again and open Finanzas. */
async function backToFinance(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await expect(navigation(page)).toBeVisible();
  await goTo(page, 'Finanzas');
  await expect(page.getByLabel('Sucursal')).toBeVisible();
}

/** Opens Finanzas, picks Mes and the first real branch; returns that branch's id. */
async function pickMesAndBranch(page: Page): Promise<string> {
  await signInDemo(page, 'dueño');
  await goTo(page, 'Finanzas');
  await expect(page.getByTestId('profit')).toBeVisible();
  await pickPeriod(page, 'Mes');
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
  await expectView(page, 'Mes', id);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/finance-url-reload.png` });
});

test('back and forward keep them, the tab included', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  // leave to another screen and come back by history: the entry's own address kept the choice
  await page.goto('about:blank');
  await page.goBack();
  await backToFinance(page);
  await expect(page.getByTestId('breakdown')).toBeVisible();
  await expectView(page, 'Mes', id);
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
  await expectView(page, 'Mes', id);
  await page.evaluate(() => {
    window.history.forward();
  });
  await expectView(page, 'Día', '');
});

test('leaving Finanzas and coming back keeps them', async ({ page }) => {
  const id = await pickMesAndBranch(page);
  await goTo(page, 'Reportes');
  await expect(page.getByRole('heading', { name: 'Reportes' }).first()).toBeVisible();
  await goTo(page, 'Finanzas');
  await expect(page.getByTestId('profit')).toBeVisible();
  await expectView(page, 'Mes', id);
});

test('an invalid value falls back to Semana and Todas without an error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/gerente?periodo=trimestre&sucursal=no-existe&vista=otra');
  await backToFinance(page);
  await expectView(page, 'Semana', '');
  await expect(page.getByRole('tab', { name: 'Resumen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});
