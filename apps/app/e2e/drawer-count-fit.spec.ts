import { expect, type Locator, type Page } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { shot } from './r7-helpers';
import { test } from './scoped';
import { navigation } from './shell-helpers';

/**
 * TM-2074: every denomination of "Contar el cajón" can be read beside its field, on a tablet and
 * a phone, with the keyboard open and with the system's text at 200 %. Nothing scrolls sideways,
 * and the last field and the save button can always be reached.
 */

const SIZES = [
  { name: 'tablet-1180x820', width: 1180, height: 820 },
  { name: 'portrait-820x1180', width: 820, height: 1180 },
  { name: 'phone-390x844', width: 390, height: 844 },
] as const;

/** What is left of the window over an open keyboard. */
const OVER_KEYBOARD = 0.55;

async function openCount(page: Page): Promise<Locator> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await navigation(page).getByRole('button', { name: 'Caja' }).click();
  await page.getByLabel('Fondo de caja').fill('1000');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  const sheet = page.getByRole('dialog', { name: 'Contar el cajón' });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Doubles every text and line height and leaves the boxes, as the system's text size does. */
async function doubleText(page: Page): Promise<void> {
  await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('body *')];
    const sizes = all.map((el) => {
      const { fontSize, lineHeight } = getComputedStyle(el);
      return { font: Number.parseFloat(fontSize), line: Number.parseFloat(lineHeight) };
    });
    all.forEach((el, i) => {
      const size = sizes[i];
      if (size === undefined) return;
      el.style.fontSize = `${String(size.font * 2)}px`;
      if (!Number.isNaN(size.line)) el.style.lineHeight = `${String(size.line * 2)}px`;
    });
  });
}

/** One line per denomination that is cut or covered, and per box that scrolls sideways. */
function problems(sheet: Locator): Promise<string[]> {
  return sheet.evaluate((dialog) => {
    const found: string[] = [];
    const box = dialog.getBoundingClientRect();
    const rows = [...dialog.querySelectorAll('.cash-count li')];
    if (rows.length !== 11) found.push(`${String(rows.length)} rows`);
    for (const row of rows) {
      const label = row.querySelector('label');
      const step = row.querySelector('.cash-step');
      if (label === null || step === null) return [...found, 'a row without label or field'];
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const field = step.getBoundingClientRect();
      if (text.left < box.left) found.push(`${label.textContent} is cut on the left`);
      if (text.right > field.left) found.push(`${label.textContent} is under its field`);
      if (field.right > box.right) found.push(`${label.textContent}: field cut on the right`);
    }
    const boxes = dialog.querySelectorAll('.pos-sheet-body, .pos-sheet-foot');
    for (const el of [document.documentElement, dialog, ...boxes]) {
      if (el.scrollWidth > el.clientWidth) found.push(`${el.classList.value} scrolls sideways`);
    }
    return found;
  });
}

/**
 * Scrolls down over the rows until `target` shows, as a finger does: `scrollIntoViewIfNeeded` also
 * moves a box that hides its overflow, which no one can scroll.
 */
async function scrollTo(page: Page, sheet: Locator, target: Locator): Promise<void> {
  await expect(async () => {
    const rows = await sheet.locator('.pos-sheet-body').boundingBox();
    const height = page.viewportSize()?.height;
    if (rows === null || height === undefined) throw new Error('The sheet has no rows.');
    const bottom = Math.min(rows.y + rows.height, height);
    await page.mouse.move(rows.x + rows.width / 2, (Math.max(rows.y, 0) + bottom) / 2);
    await page.mouse.wheel(0, 150);
    await expect(target).toBeInViewport({ ratio: 0.9, timeout: 300 });
  }).toPass({ timeout: 15_000 });
}

for (const size of SIZES) {
  for (const text of [100, 200] as const) {
    test(`${size.name}, text at ${String(text)} %: every denomination reads and is reached`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const sheet = await openCount(page);
      if (text === 200) await doubleText(page);
      await shot(page, `drawer-count-${String(text)}`);
      expect(await problems(sheet)).toEqual([]);

      const last = sheet.getByLabel('Cuántos $0.50');
      const save = sheet.getByRole('button', { name: 'Cerrar y ver el corte' });
      await page.setViewportSize({
        width: size.width,
        height: Math.round(size.height * OVER_KEYBOARD),
      });
      await scrollTo(page, sheet, last);
      await last.click();
      await page.keyboard.type('3');
      await expect(last).toHaveValue('3');
      await expect(last).toBeInViewport({ ratio: 0.9 });
      await shot(page, `drawer-count-keyboard-${String(text)}`);
      expect(await problems(sheet)).toEqual([]);
      await scrollTo(page, sheet, save);
      await save.click();
      await expect(page.getByTestId('result-counted')).toHaveText('$1.50');
    });
  }
}
