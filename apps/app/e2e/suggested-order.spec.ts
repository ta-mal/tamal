import { AxeBuilder } from '@axe-core/playwright';
import type { Route } from '@playwright/test';
import { expect, type Page, test } from './scoped';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Pedido sugerido (TM-204), against the mock API. The mock's suggestion is fixed, so what a case
 * needs beyond it (no maximum, nothing to buy) is put into its answer on the way.
 */
const ANY = '**/v1/purchasing/reorder-suggestions*';
const entry = (page: Page) => page.getByRole('button', { name: /^Queda poco de \d+ insumo/ });

interface Answer {
  groups: { lines: { max_qty?: string | null }[] }[];
}

const change = (page: Page, how: (answer: Answer) => void) =>
  page.route(ANY, async (route: Route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as Answer;
    how(answer);
    await route.fulfill({ response, json: answer });
  });

async function openInsumos(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const more = navigation(page).getByRole('button', { name: 'Más' });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Inventario/ })
      .click();
  } else await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
}

async function openOrder(page: Page): Promise<void> {
  await openInsumos(page);
  await entry(page).click();
  await expect(page.getByRole('heading', { name: 'Pedido sugerido' })).toBeFocused();
}

test('a supplier list is shared in two taps, as adjusted, and remembered today', async ({
  page,
}) => {
  // Firefox gives no clipboard permission: what the app copies is kept to be read back
  await page.addInitScript(() => {
    navigator.clipboard.writeText = (text) => {
      document.documentElement.dataset.copied = text;
      return Promise.resolve();
    };
  });
  await openOrder(page);
  const card = page.locator('.order-card').first();
  const names = await card
    .getByRole('checkbox')
    .evaluateAll((boxes) =>
      boxes.map((b) => (b.getAttribute('aria-label') ?? '').replace('Pedir ', '')),
    );
  const amount = card.getByRole('status').first();
  const before = await amount.innerText();
  await card.getByRole('button', { name: `Pedir más ${names[0] ?? ''}` }).click();
  await expect(amount).not.toHaveText(before);
  if (names[1] !== undefined) await card.getByRole('checkbox').nth(1).uncheck();

  await card.getByRole('button', { name: /^Compartir pedido de / }).click();
  const box = page.getByRole('dialog', { name: 'Compartir', exact: true });
  const href = await box.getByRole('link', { name: 'WhatsApp' }).getAttribute('href');
  await box.getByRole('button', { name: 'Copiar texto' }).click();
  const text = await page.evaluate(() => document.documentElement.dataset.copied ?? '');
  expect(href).toBe(`https://wa.me/?text=${encodeURIComponent(text)}`);
  expect(text).toMatch(/^.+:\n\n- /);
  expect(text).toContain(await amount.innerText());
  expect(text).toContain(names[0]);
  if (names[1] !== undefined) expect(text).not.toContain(names[1]);
  await expect(card.getByText('Compartido hoy')).toBeVisible();

  await page.locator('.order').getByRole('button', { name: 'Insumos' }).click();
  await expect(entry(page)).toBeFocused();
  await entry(page).click();
  await expect(card.getByText('Compartido hoy')).toBeVisible();
});

test('a missing maximum is set right there', async ({ page }) => {
  await change(page, (answer) => {
    const line = answer.groups[0]?.lines[0];
    if (line) line.max_qty = null;
  });
  const saved: unknown[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH') saved.push(r.postDataJSON());
  });
  await openOrder(page);
  const card = page.locator('.order-card').first();
  await expect(card.getByText(/^Solo llega a tu mínimo/)).toBeVisible();
  await card.getByRole('button', { name: 'Decir cuánto quiero tener' }).click();
  const sheet = page.getByRole('dialog', { name: /^¿Cuánto .+ quieres tener\?$/ });
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await expect(sheet.getByText(/que es tu mínimo/)).toBeVisible();
  await sheet.getByRole('textbox').fill('999');
  await sheet.getByRole('textbox').press('Enter');
  await expect(page.getByText('Cantidad guardada')).toBeVisible();
  await expect(sheet).toHaveCount(0);
  expect(JSON.stringify(saved[0])).toMatch(/"max_qty":"999(000)?"/);
});

test('with nothing under its minimum there is no way in', async ({ page }) => {
  await change(page, (answer) => {
    answer.groups = [];
  });
  await openInsumos(page);
  await expect(entry(page)).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`fits and works by keyboard at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openOrder(page);
    const box = page.getByRole('checkbox', { name: /^Pedir / }).first();
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(wide).toBe(false);
    const { violations } = await new AxeBuilder({ page }).include('.order').analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html ?? ''}`)).toEqual([]);
    const dir = process.env.TAMAL_SHOTS;
    if (dir !== undefined) {
      await page.screenshot({ path: `${dir}/order-${String(width)}.png`, fullPage: true });
      await page
        .getByRole('button', { name: /^Compartir pedido de / })
        .first()
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.screenshot({
        path: `${dir}/share-${String(width)}.png`,
        animations: 'disabled',
      });
      await page.keyboard.press('Escape');
      await page.locator('.order').getByRole('button', { name: 'Insumos' }).click();
      await page.screenshot({ path: `${dir}/entry-${String(width)}.png` });
    }
  });
}
