import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * Blind-test round 4 on a phone (#1210, #1212, #1213): the category tabs keep their height, the
 * manager's PIN pad never lies over the form's fields and the void goes through, and after a split
 * Cobrar is whole in the bottom bar. `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG`
 * names them: before, after). The mock is shared and never reset: own dishes, own tables.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const PHONES = [
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 360, height: 640 },
];
const BIG = [
  { width: 800, height: 1280 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );
}

/** A table of its own; with `dish` a dish of `price` centavos on it (sent when `send`). */
async function seat(
  page: Page,
  who: { name: string; pin: string },
  size: { width: number; height: number },
  opts: { dish: boolean; send: boolean; price?: number; pastQuick?: boolean },
): Promise<string> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  if (opts.dish) {
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    const stations = await page.request.get('/v1/stations', { headers: OWNER });
    const kitchen = (
      (await stations.json()) as { items: { id: string; name: string }[] }
    ).items.find((s) => s.name === 'Cocina');
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: opts.price ?? 21000, station_id: kitchen?.id },
    });
    expect(made.ok()).toBe(true);
  }
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  if (opts.pastQuick === true) await page.clock.install();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await table(page, label).click();
  if (!opts.dish) return name;
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  if (opts.send) {
    await ticket(page)
      .getByRole('button', { name: /^Enviar/ })
      .click();
    await expect(table(page, label)).toContainText('$');
    // #2049: past the quick void's 90 s, so the void sheet is the manager's PIN path.
    if (opts.pastQuick === true) await page.clock.fastForward(91_000);
    await table(page, label).click();
  }
  return name;
}

/** True when the point at the middle of `el` belongs to `el` (nothing lies over it). */
async function onTop(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && node.contains(hit);
  });
}

for (const size of [...PHONES, ...BIG]) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`category tabs keep their height and lie under no dish at ${tag} (#1210)`, async ({
    page,
  }) => {
    await seat(page, { name: 'Beto', pin: '2222' }, size, { dish: false, send: false });
    await expect(menu(page).getByRole('searchbox', { name: 'Buscar en el menú' })).toBeVisible();
    await settled(page);
    await shot(page, '10-tabs');
    const cats = menu(page).getByRole('group', { name: 'Categorías' });
    const tabs = cats.getByRole('button');
    await expect(tabs.first()).toBeVisible();
    expect(await tabs.count()).toBeGreaterThan(1);
    const box = await tabs.first().boundingBox();
    // A short phone's and a 1024 px tablet's chips are 40 px (round 8, #1260, #1303: the second row
    // of dishes with a split up, and the ticket's lines beside the bar).
    const small = size.height < 760 || size.width === 1024;
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(small ? 39.5 : 47.5);
    expect((await cats.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(small ? 39.5 : 47.5);
    await expect(tabs.first()).toBeInViewport({ ratio: 1 });
    expect(await onTop(tabs.first())).toBe(true);
    // A second tab is one tap: it opens its category.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'true');
  });
}

for (const size of [...PHONES, ...BIG]) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`after a split in 3, Cobrar is whole in the bottom bar at ${tag} (#1213)`, async ({
    page,
  }) => {
    await seat(page, { name: 'Beto', pin: '2222' }, size, { dish: true, send: true, price: 15500 });
    await openOrder(page);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: 'Entre 3' })
      .click();
    await expect(page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem')).toHaveCount(
      3,
    );
    await settled(page);
    await shot(page, '20-split-3');
    const pay = page.getByRole('button', { name: /^Cobrar/ });
    await expect(pay).toBeInViewport({ ratio: 1 });
    expect(await onTop(pay)).toBe(true);
    // The page itself does not scroll to reach it, and the menu keeps its search and tabs.
    const scrolled = await page.evaluate(() => {
      const panel = document.querySelector('.panel');
      return (panel?.scrollHeight ?? 0) > (panel?.clientHeight ?? 0) + 1;
    });
    expect(scrolled).toBe(false);
    if (size.width < 720) {
      await expect(menu(page).getByRole('searchbox', { name: 'Buscar en el menú' })).toBeVisible();
    }
  });
}

for (const size of [...PHONES, ...BIG]) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`void: nothing lies under the PIN pad and a phone completes it at ${tag} (#1212)`, async ({
    page,
  }) => {
    const name = await seat(page, { name: 'Ana', pin: '3333' }, size, {
      dish: true,
      send: true,
      price: 4000,
      pastQuick: true,
    });
    await openOrder(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    const sheet = page.getByRole('dialog', { name: /^Anular / });
    await expect(sheet).toBeVisible();
    await settled(page);
    await shot(page, '30-void-open');
    // Every question is reachable: none of its controls is covered by the pad, at rest or after
    // each answer (a tap on the manager's name never lands on a key).
    const covered = async (): Promise<string[]> =>
      sheet.evaluate((root) => {
        const pad = root.querySelector('.pos-void-pad')?.getBoundingClientRect();
        const body = root.querySelector('.pos-sheet-body')?.getBoundingClientRect();
        if (pad === undefined || body === undefined) return ['no pad'];
        const out: string[] = [];
        for (const el of root.querySelectorAll('.pos-void .pos-chip, .pos-void input')) {
          const r = el.getBoundingClientRect();
          const shown = r.bottom > body.top && r.top < body.bottom;
          const across = r.right > pad.left + 1 && r.left < pad.right - 1;
          if (shown && across && r.bottom > pad.top + 1 && r.top < pad.bottom - 1) {
            out.push(el.textContent.trim() || el.id);
          }
        }
        return out;
      });
    expect(await covered()).toEqual([]);
    await sheet.getByRole('radio', { name: 'Se acabó' }).click();
    await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
    expect(await covered()).toEqual([]);
    // There is no manager to choose (#1216): no question hides behind the pad.
    await expect(sheet.getByRole('radio', { name: 'Marisol' })).toHaveCount(0);
    await settled(page);
    await shot(page, '31-void-manager');
    // Answering the second question brings the pad into view: its keys are tapped with no scrolling.
    for (const digit of ['1', '5', '0']) {
      await expect(sheet.locator('.pin-key', { hasText: new RegExp(`^${digit}$`) })).toBeInViewport(
        { ratio: 1 },
      );
    }
    await typePin(page, '1111');
    await expect(sheet).toHaveCount(0);
  });
}

for (const size of PHONES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`discount: the manager's PIN pad is in view after the manager is chosen at ${tag} (#1212)`, async ({
    page,
  }) => {
    const name = await seat(page, { name: 'Ana', pin: '3333' }, size, {
      dish: true,
      send: true,
      price: 4000,
    });
    await openOrder(page);
    await ticket(page)
      .getByRole('button', { name: `Descuento en ${name}` })
      .click();
    const sheet = page.getByRole('dialog', { name: /^Descuento en / });
    await expect(sheet).toBeVisible();
    await settled(page);
    await shot(page, '40-discount-open');
    await sheet.getByRole('button', { name: '10 %' }).click();
    await sheet.getByRole('radio', { name: 'Queja del cliente' }).click();
    await sheet.getByRole('radio', { name: 'Marisol' }).click();
    await settled(page);
    await shot(page, '41-discount-manager');
    await expect(sheet.locator('.pin-key', { hasText: /^5$/ })).toBeInViewport({ ratio: 1 });
    await expect(sheet.locator('.pin-key', { hasText: /^0$/ })).toBeInViewport({ ratio: 1 });
  });
}
