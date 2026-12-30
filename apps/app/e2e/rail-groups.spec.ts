import { AxeBuilder } from '@axe-core/playwright';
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
    await expect(subs.getByRole('button')).toHaveText(['Resumen', 'Gastos y nómina']);
    await expect(nav.getByRole('button', { name: 'Finanzas', exact: true })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(subs.getByRole('button', { name: 'Resumen' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(subs.locator('[aria-current="page"]')).toHaveCount(1);
    // The rail lists the sections, so the page does not repeat them.
    await expect(page.getByRole('list', { name: 'Secciones de Finanzas' })).toBeHidden();
    // Every target of the rail, sub-items included, is at least 48 px.
    const boxes = await nav
      .getByRole('button')
      .evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().height));
    for (const h of boxes) expect(h).toBeGreaterThanOrEqual(48);

    // The screen of a place is downloaded the first time it opens, and when it mounts it takes the
    // keyboard focus onto its title. Focusing the sub-item before that lets the screen steal the
    // focus, and Enter then lands on the title (seen on slow CI). So wait for the title to hold it.
    await expect(page.locator('section.module .title')).toBeFocused();
    const expenses = subs.getByRole('button', { name: 'Gastos y nómina' });
    await expenses.focus();
    await page.keyboard.press('Enter');
    await expect(expenses).toHaveAttribute('aria-current', 'page');
    await expect(subs.getByRole('button', { name: 'Resumen' })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    await expect(tab('Gastos')).toHaveAttribute('aria-selected', 'true');
    // the tabs of the page and the rail say the same place
    await tab('Resumen').click();
    await expect(subs.getByRole('button', { name: 'Resumen' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await nav.getByRole('button', { name: 'Alertas' }).click();
    await expect(nav.getByRole('group', { name: 'Secciones de Finanzas' })).toBeHidden();
  });

  test('below 960 px the tab chosen is the section the rail marks', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletPortrait);
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: 'Finanzas', exact: true }).click();
    await page.getByRole('tab', { name: 'Nómina', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(navigation(page).getByRole('button', { name: 'Gastos y nómina' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('Finanzas open has no accessibility violations', async ({ page }) => {
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: 'Finanzas', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Finanzas', level: 1 })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: 'Resumen' })).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    expect(violations).toEqual([]);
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
