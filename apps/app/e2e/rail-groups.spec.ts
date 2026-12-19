import { expect, test } from './scoped';
import { navigation, signInDemo, SIZES } from './shell-helpers';

/** The laptop rail (#1110): groups, and Finanzas open into its sections. */
test.describe('the grouped rail (#1110)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('owner: Finanzas opens into its sections, reachable and marked by keyboard', async ({
    page,
  }) => {
    await signInDemo(page, 'dueño');
    const nav = navigation(page);
    await expect(nav.getByRole('group', { name: 'Secciones de Finanzas' })).toBeHidden();
    await nav.getByRole('button', { name: 'Finanzas', exact: true }).click();
    const subs = nav.getByRole('group', { name: 'Secciones de Finanzas' });
    await expect(subs.getByRole('button')).toHaveText([
      'Resumen',
      'Estado de resultados',
      'Gastos',
      'Nómina',
    ]);
    await expect(subs.getByRole('button', { name: 'Resumen' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const payroll = subs.getByRole('button', { name: 'Nómina' });
    await payroll.focus();
    await page.keyboard.press('Enter');
    await expect(payroll).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Nómina', level: 2 })).toBeVisible();
    await nav.getByRole('button', { name: 'Alertas' }).click();
    await expect(nav.getByRole('group', { name: 'Secciones de Finanzas' })).toBeHidden();
  });

  test('manager: no Finanzas, no Ajustes, groups kept', async ({ page }) => {
    await signInDemo(page, 'gerente');
    const nav = navigation(page);
    await expect(nav.getByRole('button', { name: 'Finanzas', exact: true })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'Ajustes' })).toHaveCount(0);
    await expect(nav.getByText('Administración', { exact: true })).toBeVisible();
  });

  test('phone keeps its bar, with no sub-items', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await signInDemo(page, 'dueño');
    await expect(navigation(page).getByRole('button', { name: 'Resumen' })).toHaveCount(0);
  });
});
