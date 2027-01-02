import { expect, type Page } from '@playwright/test';

/**
 * TM-2327: whether a manager's pad in an open sheet is in reach of a finger. Nothing here scrolls:
 * Playwright's own clicks scroll a key into view first, so a key under the sheet's footer would
 * still pass a `click()`.
 */

const KEY = 'dialog[open] .pos-void-pad .pin-key';

/** The pad's keys whose centre, or the strip just above their bottom edge, is not the key. */
export function hiddenPadKeys(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const keys = [...document.querySelectorAll<HTMLElement>(selector)];
    if (keys.length !== 11) return [`${String(keys.length)} keys`];
    const mine = (key: HTMLElement, x: number, y: number) => {
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
      const hit = document.elementFromPoint(x, y);
      return hit !== null && key.contains(hit);
    };
    return keys
      .filter((key) => {
        const r = key.getBoundingClientRect();
        const x = r.left + r.width / 2;
        return !mine(key, x, r.top + r.height / 2) || !mine(key, x, r.bottom - 4);
      })
      .map((key) => key.textContent.trim());
  }, KEY);
}

/** A tap at the key's centre, where a finger lands: no scrolling first. */
export async function tapPadKey(page: Page, label: string): Promise<void> {
  const key = page.locator(KEY, { hasText: new RegExp(`^${label}$`) });
  await expect(key).toBeEnabled();
  const box = await key.boundingBox();
  if (box === null) throw new Error(`The key ${label} is not drawn.`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
