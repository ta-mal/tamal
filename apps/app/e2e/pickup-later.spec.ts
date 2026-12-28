import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  keepSalesOnTablet,
  leaveOrder,
  openPay,
  pairByLink,
  tapDish,
  tapInBag,
  unfold,
} from './helpers';
import { layoutProblems, shot } from './r7-helpers';
import { navigation } from './shell-helpers';

/**
 * A take-out for later (TM-1649), against the mock API: the "¿Para cuándo?" chip in the order's
 * bar costs two taps for 15, 30 or 45 min (the chip, the preset) and none for "Ahora"; "Recoge
 * HH:MM" shows on the lit chip, on the floor card and in Cocina, where the order waits under
 * "Programados" until "Mandar ya"; a named, timed take-out is never behind "Ver todos". Every test pairs its own tablet (what it sells stays
 * on the tablet), makes its own dish and gives its orders names no other run uses.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const CLOCK = /\d{1,2}:\d{2}/;

async function makeDish(page: Page, name: string): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

/** Takes the dish off the shared menu again. Best effort: the page may be gone. */
async function removeDish(page: Page, id: string): Promise<void> {
  await page.request
    .patch(`/v1/menu/items/${id}`, {
      headers: OWNER,
      data: { is_active: false },
      timeout: 5_000,
    })
    .catch(() => undefined);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sinMesa = (page: Page) => page.getByRole('region', { name: 'Sin mesa' });
/** The one "¿Para cuándo?" chip in the order's bar; it opens the sheet with the presets. */
const chip = (page: Page) => page.getByTestId('pickup-bar');
const presets = (page: Page) =>
  page.getByRole('dialog').getByRole('group', { name: '¿Para cuándo?' });

/** A preset: the chip, then the preset in the sheet (two taps); the sheet closes on the choice. */
async function preset(page: Page, label: string, taps?: Taps): Promise<void> {
  if (taps === undefined) await chip(page).click();
  else await taps.tap(chip(page));
  const button = presets(page).getByRole('button', { name: label, exact: true });
  if (taps === undefined) await button.click();
  else await taps.tap(button);
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** The hour on the lit chip ("13:40"), read from its name: a phone shows the hour only. */
async function litClock(page: Page): Promise<string> {
  await expect(chip(page)).toHaveAccessibleName(/^¿Para cuándo\? Recoge \d{1,2}:\d{2}$/);
  return (CLOCK.exec((await chip(page).getAttribute('aria-label')) ?? '') ?? [''])[0];
}

/** A tablet of its own: what it sells stays on it, so no other test sees these orders. */
async function tablet(page: Page): Promise<void> {
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await expect(page.getByRole('heading', { name: 'Hola, Beto' })).toBeVisible();
}

/** Counts the taps a test makes, so a number in an assertion is measured, not assumed. */
class Taps {
  count = 0;
  async tap(target: Locator): Promise<void> {
    this.count += 1;
    await target.click();
  }
}

async function startTakeout(page: Page, taps?: Taps): Promise<void> {
  const button = page
    .getByRole('group', { name: 'Pedido sin mesa' })
    .getByRole('button', { name: 'Para llevar' });
  if (taps === undefined) await button.click();
  else await taps.tap(button);
  await expect(page.getByRole('heading', { name: /Para llevar/ })).toBeVisible();
  await expect(chip(page)).toBeVisible();
}

async function name(page: Page, who: string): Promise<void> {
  await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
  await page.keyboard.type(who);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
}

async function addDish(page: Page, dish: string, taps?: Taps): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const face = menu(page).getByRole('button', { name: new RegExp(dish) });
  if (taps !== undefined) taps.count += 1;
  await tapDish(face);
  // The order exists once its folio is in the header (hidden by CSS at this width).
  await expect(page.locator('.pos-order-head .pos-folio')).toBeAttached();
  await expect(ticket(page).getByRole('button', { name: /^Enviar \(1\)/ })).toBeVisible();
}

async function send(page: Page, taps?: Taps): Promise<void> {
  const enviar = ticket(page).getByRole('button', { name: /^Enviar \(/ });
  if (taps === undefined) await enviar.click();
  else await taps.tap(enviar);
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
}

async function openFloor(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await expect(sinMesa(page)).toBeVisible();
}

test.describe('a take-out for later (TM-1649)', () => {
  test.setTimeout(150_000);

  test('"30 min" is two taps after the dish and "Ahora" needs none', async ({ page }, info) => {
    const dish = unique('Pozole');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);

      // "30 min": Para llevar, the dish, then the chip and the preset: two taps (it was one when
      // the chips were a row of their own, which cost the menu a row of dishes).
      const later = new Taps();
      await startTakeout(page, later);
      await addDish(page, dish, later);
      const afterDish = later.count;
      await expect(chip(page)).toHaveAccessibleName('¿Para cuándo? Ahora');
      await preset(page, '30 min', later);
      const pickupTaps = later.count - afterDish;
      expect(pickupTaps).toBe(2);
      expect(await litClock(page)).not.toBe('');
      await chip(page).click();
      await expect(presets(page).getByRole('button', { name: 'Ahora' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await shot(page, 'pickup-sheet');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await send(page, later);
      await expect(page.getByText(/Programado/).first()).toBeVisible();
      info.annotations.push({
        type: 'taps',
        description: `30 min: ${String(pickupTaps)} after the dish, ${String(later.count)} in all`,
      });

      // "Ahora": no tap on the bar at all, and the order is a normal ticket in Cocina.
      const dishNow = unique('Caldo');
      const idNow = await makeDish(page, dishNow);
      try {
        await openFloor(page);
        const now = new Taps();
        await startTakeout(page, now);
        await addDish(page, dishNow, now);
        const beforeBar = now.count;
        await expect(chip(page)).toHaveAccessibleName('¿Para cuándo? Ahora');
        expect(now.count - beforeBar).toBe(0);
        await send(page, now);
        await expect(ticket(page).getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
        await expect(page.getByText(/Programado/)).toHaveCount(0);
        info.annotations.push({
          type: 'taps',
          description: `Ahora: 0 after the dish, ${String(now.count)} in all`,
        });
        await leaveOrder(page);
        await openCocina(page);
        await expect(page.getByTestId('cocina-ticket').filter({ hasText: dishNow })).toHaveCount(1);
        // Only the 30 min order waits; the Ahora one is a live ticket, not a second held row.
        await expect(page.locator('.cocina-held-row')).toHaveCount(1);
        await expect(page.getByTestId('cocina-ticket').filter({ hasText: dish })).toHaveCount(0);
      } finally {
        await removeDish(page, idNow);
      }
    } finally {
      await removeDish(page, id);
    }
  });

  test('"Recoge" on the chip, the floor card and Cocina; "Mandar ya" makes it a live ticket', async ({
    page,
  }) => {
    const dish = unique('Tinga');
    const who = unique('Rosa');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);
      await startTakeout(page);
      await name(page, who);
      await addDish(page, dish);
      await preset(page, '30 min');
      const clock = await litClock(page);
      expect(clock).not.toBe('');
      await expect(chip(page)).toContainText(`Recoge ${clock}`);
      await send(page);
      await expect(page.getByText(/Programado/).first()).toBeVisible();

      // The floor card: its time and "Programado".
      await expect(sinMesa(page)).toBeVisible();
      const card = sinMesa(page).locator('[data-order-id]', { hasText: who });
      await unfold(page, card);
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(`Recoge ${clock}`);
      await expect(card).toContainText('Programado');

      // Cocina: under "Programados", and not a live ticket.
      await openCocina(page);
      const held = page.getByTestId('cocina-held');
      await expect(held).toBeVisible();
      const row = held.locator('.cocina-held-row', { hasText: who });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(`Recoge ${clock}`);
      await expect(page.getByTestId('cocina-ticket').filter({ hasText: dish })).toHaveCount(0);

      // "Mandar ya": the row goes, a live ticket comes, its header says "Recoge HH:MM".
      await row.getByRole('button', { name: /^Mandar ya/ }).click();
      await expect(held.locator('.cocina-held-row', { hasText: who })).toHaveCount(0);
      const live = page.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(live).toHaveCount(1);
      await expect(live.getByTestId('cocina-pickup')).toHaveText(`Recoge ${clock}`);
    } finally {
      await removeDish(page, id);
    }
  });

  test('a named take-out with a pickup time is visible without "Ver todos", past 3 other open ones', async ({
    page,
  }) => {
    const dish = unique('Gordita');
    const who = unique('Lupe');
    const id = await makeDish(page, dish);
    try {
      await tablet(page);
      // Three other open take-outs, unnamed, each with a dish left unsent.
      for (let n = 0; n < 3; n += 1) {
        await startTakeout(page);
        await addDish(page, dish);
        await leaveOrder(page);
        await expect(sinMesa(page)).toBeVisible();
      }
      // The named one, for later.
      await startTakeout(page);
      await name(page, who);
      await addDish(page, dish);
      await preset(page, '45 min');
      expect(await litClock(page)).not.toBe('');
      await send(page);
      await expect(page.getByText(/Programado/).first()).toBeVisible();

      await expect(sinMesa(page)).toBeVisible();
      const card = sinMesa(page).locator('[data-order-id]', { hasText: who });
      await expect(card).toHaveCount(1);
      // Visible with the strip folded: "Ver todos" is still there, and nobody tapped it.
      await expect(card).toBeVisible();
      await expect(page.getByRole('button', { name: /^Ver todos/ })).toBeVisible();
      await expect(card).toContainText(/Recoge \d/);
    } finally {
      await removeDish(page, id);
    }
  });

  // A 1024 px tablet (the bar is a column there and the held chip is its widest) and a 360 px
  // phone (the chip says "Programado" in place of the hour: a word, never the colour alone).
  for (const size of [
    { width: 1024, height: 768 },
    { width: 360, height: 640 },
  ]) {
    test(`a held take-out says "Programado" on its chip; "Mandar ya" in its sheet sends it, ${String(size.width)} px`, async ({
      page,
    }) => {
      await heldThenFired(page, size);
    });
  }
});

// #1775: a take-out with no name and its hour set holds the most buttons a bar has (a phone, and
// a 1024 px tablet where the bar is a column); with "Alergia", marked or not, they still stay
// inside the bar, every one a whole tap target (44x40 at least). Under 380 px there is no room
// for it in that bar: it shows once the take-out has a name, at the end of the name's row.
test.describe('an unnamed take-out with its hour on a phone (#1775)', () => {
  test.setTimeout(120_000);
  for (const size of [
    { width: 360, height: 640 },
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 1024, height: 768 },
  ]) {
    test(`the bar's buttons stay inside it, ${String(size.width)}x${String(size.height)}`, async ({
      page,
    }) => {
      const dish = unique('Molote');
      const id = await makeDish(page, dish);
      try {
        await page.setViewportSize(size);
        await tablet(page);
        await startTakeout(page);
        await addDish(page, dish);
        await preset(page, '30 min');
        await expect(chip(page)).toHaveAccessibleName(/Recoge \d{1,2}:\d{2}/);
        const allergy = page.getByTestId('table-allergy');
        const wrong = () =>
          page.locator('.pos-order-head').evaluate((head) => {
            const bar = head.getBoundingClientRect();
            const out: string[] = [];
            for (const button of head.querySelectorAll(':scope > button')) {
              const r = button.getBoundingClientRect();
              if (getComputedStyle(button).display === 'none') continue;
              const what = `${button.className} ${String(Math.round(r.width))}x${String(Math.round(r.height))}`;
              if (r.right > bar.right + 1 || r.left < bar.left - 1) out.push(`${what} outside`);
              if (r.width < 44 || r.height < 40) out.push(`${what} too small`);
            }
            if (head.scrollWidth > head.clientWidth + 1) out.push('the bar scrolls sideways');
            return out;
          });
        if (size.width < 380) {
          await expect(allergy).toBeHidden();
          expect(await wrong()).toEqual([]);
          await name(page, unique('Rosa'));
        }
        await expect(allergy).toBeVisible();
        expect(await wrong()).toEqual([]);
        expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
        // Marked, it is filled in wine and named for the allergy; the bar still holds it.
        await allergy.click();
        const sheet = page.getByRole('dialog', { name: 'Alergia en la mesa' });
        await sheet.getByRole('button', { name: 'Cacahuate', exact: true }).click();
        await sheet.getByRole('button', { name: 'Marcar alergia' }).click();
        await expect(sheet).toBeHidden();
        await expect(allergy).toHaveAccessibleName(/Cacahuate/);
        await expect(allergy).toHaveClass(/is-marked/);
        expect(await wrong()).toEqual([]);
        expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
      } finally {
        await removeDish(page, id);
      }
    });
  }
});

test.describe('a take-out for later paid ahead (TM-1649 with #1679)', () => {
  test.setTimeout(150_000);

  // A dish of a held take-out was never cooked: "Devolver un platillo" (the kitchen's cost stays)
  // would give the money back while the held ticket still prints it at fire time. While held, the
  // closed bill offers no refund; "Reabrir" and "Anular" take an uncooked dish off.
  test('while it is held, its closed bill offers no "Devolver un platillo"', async ({ page }) => {
    const dish = unique('Tamal');
    const id = await makeDish(page, dish);
    try {
      await page.addInitScript(() => {
        (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
          print: () => Promise.resolve({ ok: true }),
        };
      });
      await tablet(page);
      await startTakeout(page);
      await addDish(page, dish);
      await preset(page, '30 min');
      await send(page);
      await backToTable(page);
      await expect(chip(page).getByText('Programado')).toBeVisible();
      const head = page.locator('.pos-order-head .pos-folio');
      await expect(head).toHaveText(/\S/);
      const folio = ((await head.textContent()) ?? '').trim();

      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('radio', { name: 'Efectivo' }).check();
      await pay.getByLabel('Recibido').fill('35');
      await pay.getByRole('button', { name: 'Cobrar $35.00' }).click();
      const notice = page.getByTestId('closed-notice');
      await expect(notice).toContainText('Cuenta cerrada');
      await expect(notice).not.toContainText('Imprimiendo el recibo');
      await page.getByRole('button', { name: 'Listo' }).click();
      // #1817: paid ahead, it waits on "Para llevar" ("Programado"): its card opens the paid bill.
      // Its own bag: the shared mock brings other tests' bags to this floor too.
      const bag = page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: folio });
      await expect(bag.getByTestId('pickup-kitchen')).toHaveText('Programado');
      await tapInBag(page, bag, 'pickup-card');
      // The settled closed bill: its header and "Reabrir cuenta" in sight.
      await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Reabrir/ })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Devolver un platillo' })).toHaveCount(0);
    } finally {
      await removeDish(page, id);
    }
  });
});

async function heldThenFired(page: Page, size: { width: number; height: number }): Promise<void> {
  const dish = unique('Sope');
  const who = unique('Inés');
  const id = await makeDish(page, dish);
  try {
    await page.setViewportSize(size);
    await tablet(page);
    await startTakeout(page);
    await name(page, who);
    await addDish(page, dish);
    await preset(page, '30 min');
    await send(page);
    await expect(sinMesa(page)).toBeVisible();

    // Back on the order: the chip says "Programado" (its name "Recoge HH:MM · Programado") and
    // the bar stays whole.
    const card = sinMesa(page).locator('[data-order-id]', { hasText: who });
    await unfold(page, card);
    await card.click();
    await page.getByRole('button', { name: 'Seguir pedido' }).click();
    // The settled screen: the order read (no "Abriendo el pedido…"), its folio in the bar.
    await expect(page.getByRole('status').filter({ hasText: 'Abriendo el pedido' })).toHaveCount(0);
    await expect(page.locator('.pos-order-head .pos-folio')).toBeAttached();
    await expect(chip(page)).toHaveAccessibleName(
      /^¿Para cuándo\? Recoge \d{1,2}:\d{2} · Programado$/,
    );
    await expect(chip(page).getByText('Programado')).toBeVisible();
    expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
    // The bar's buttons share one row (the name may take a row of its own under them): their
    // middles within a few px (a second row would be 40 px or more below).
    // #1775: "Alergia" on a 1024 px tablet (1020 px and up) is one of them, so the name's row
    // stays as tall as the name and the menu keeps its two rows of dishes; a phone's row has no
    // room for it, and there it ends the name's row.
    await expect(page.locator('.pos-order-head > .pos-table-allergy')).toBeVisible();
    const onTablet = size.width >= 1020;
    const place = await page.locator('.pos-order-head').evaluate((head, tabletBar) => {
      const box = (selector: string) => head.querySelector(selector)?.getBoundingClientRect();
      const [bar, button, name, back] = [
        head.getBoundingClientRect(),
        box('.pos-table-allergy'),
        box('h1, h2'),
        box('.pos-back-button'),
      ];
      if (button === undefined || name === undefined || back === undefined) return 'missing';
      if (button.right > bar.right + 1 || button.left < bar.left - 1) return 'outside the bar';
      if (button.width < 44 || button.height < 40) return 'too small';
      if (!tabletBar) {
        return button.top < name.bottom && button.bottom > name.top ? 'ok' : 'not on the name row';
      }
      const middle = (r: DOMRect) => r.top + r.height / 2;
      if (Math.abs(middle(button) - middle(back)) > 6) return 'not on the buttons row';
      return button.bottom <= name.top ? 'ok' : 'the name row is taller than the name';
    }, onTablet);
    expect(place).toBe('ok');
    const middles = await page
      .locator('.pos-order-head > button:not(.pos-table-allergy)')
      .evaluateAll((all) =>
        all.map((b) => {
          const r = b.getBoundingClientRect();
          return Math.round(r.top + r.height / 2);
        }),
      );
    expect(
      Math.max(...middles) - Math.min(...middles),
      JSON.stringify(middles),
    ).toBeLessThanOrEqual(6);
    await shot(page, `pickup-held-${String(size.width)}`);
    // One line of text: the chip is as tall as the bar's other buttons, never two lines.
    const chipHeight = await chip(page).evaluate((el) => el.getBoundingClientRect().height);
    expect(chipHeight).toBeLessThanOrEqual(48);
    // #1673 with the hold: no "Rehacer" while the kitchen has no ticket of the dish yet (it would
    // print a REHACER that "replaces" nothing and the dish would be cooked twice at fire time).
    // On a tablet the ticket is a column beside the menu, its sent dish's buttons in sight.
    const tabletSize = size.width >= 1000;
    if (tabletSize) {
      await expect(page.getByRole('button', { name: `Anular ${dish}`, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: `Rehacer ${dish}`, exact: true })).toHaveCount(
        0,
      );
    }

    // Its sheet: what is held and "Mandar ya"; one tap sends it and the chip is not held.
    await chip(page).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByText(/^Programado para las \d{1,2}:\d{2}/)).toBeVisible();
    await sheet.getByRole('button', { name: 'Mandar ya', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(chip(page)).toHaveAccessibleName(/^¿Para cuándo\? Recoge \d{1,2}:\d{2}$/);
    if (tabletSize) {
      await expect(
        page.getByRole('button', { name: `Rehacer ${dish}`, exact: true }),
      ).toBeVisible();
    }

    // Cocina: a live ticket, not a "Programados" row.
    await leaveOrder(page);
    await openCocina(page);
    await expect(page.getByTestId('cocina-ticket').filter({ hasText: dish })).toHaveCount(1);
    await expect(page.locator('.cocina-held-row', { hasText: who })).toHaveCount(0);
  } finally {
    await removeDish(page, id);
  }
}
