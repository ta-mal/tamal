import { expect, test } from './base';
import {
  checks,
  expectFootWhole,
  menu,
  payPart,
  seat,
  send,
  shot,
  split,
  ticket,
  wholeLines,
} from './ticket-helpers';

/**
 * #1191 and #1190: on a landscape tablet the ticket shows several order lines (a waiter checks the
 * order at a glance), with the guest chips, the strips, the send notice and the foot all in view,
 * and a split table's part label never prints over Cobrar. The mock is shared and never reset:
 * every dish has a name no other run uses and every test sells on a table of its own.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
];

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test.describe(`the ticket at ${tag} (#1191)`, () => {
    test('five new dishes: at least four lines whole, the guests chosen, the foot in view', async ({
      page,
    }) => {
      await seat(page, size, 5);
      const chip = ticket(page).getByRole('button', { name: '3 personas' });
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await shot(page, 'ticket-new');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      const pay = await page.getByRole('button', { name: /^Cobrar/ }).boundingBox();
      expect(pay?.height ?? 0).toBeGreaterThanOrEqual(56);
    });

    test('only the selected line shows its buttons, as one row; a tap on another line moves them', async ({
      page,
    }) => {
      const names = await seat(page, size, 5);
      const lines = ticket(page).locator('.pos-tline');
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      // The newest dish is the selected one until the waiter taps another.
      await expect(lines.nth(4).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await lines.nth(1).locator('.pos-tline-main').click();
      await expect(lines.nth(1).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      await expect(lines.nth(1)).toContainText(names[1] ?? '');
      // The row of buttons is as tall as one 48 px target.
      const row = await lines.nth(1).locator('.pos-tline-controls').boundingBox();
      expect(row?.height ?? 0).toBeLessThanOrEqual(52);
    });

    test('the keyboard selects a line, and a sent line shows Descuento and Anular side by side', async ({
      page,
    }) => {
      await seat(page, size, 3);
      const lines = ticket(page).locator('.pos-tline');
      await lines.nth(0).locator('.pos-tline-main').focus();
      await page.keyboard.press('Enter');
      await expect(lines.nth(0).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      // The "no printer" note can show while a station's lines are still drawn unsent, sorted
      // after the sent ones; they move back when its stamp lands. A tap then can select the line
      // that moves away (main CI run 51915494796). `send` waits for "Todo enviado" (#1581).
      await send(page);
      await lines.nth(1).locator('.pos-tline-main').click();
      const void1 = lines.nth(1).getByRole('button', { name: /^Anular/ });
      const disc1 = lines.nth(1).getByRole('button', { name: /^Descuento/ });
      await expect(void1).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Anular/ })).toHaveCount(1);
      const [a, b] = [await disc1.boundingBox(), await void1.boundingBox()];
      expect(Math.abs((a?.y ?? 0) - (b?.y ?? 99))).toBeLessThanOrEqual(1);
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(48);
    });

    test('a sent order with the no-printer notice keeps at least four lines whole', async ({
      page,
    }) => {
      await seat(page, size, 5);
      await send(page);
      await shot(page, 'ticket-sent-notice');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });

    test('a split table keeps at least four lines whole, before and after a part is paid', async ({
      page,
    }) => {
      await seat(page, size, 5, { price: 9250 * 3 });
      await split(page, 3);
      await shot(page, 'ticket-split');
      expect(await wholeLines(page), 'split').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      await payPart(page);
      await shot(page, 'ticket-part-paid');
      expect(await wholeLines(page), 'part paid').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });

    test('sent, split in 3 and one part paid (the fullest ticket): at least four lines whole', async ({
      page,
    }) => {
      await seat(page, size, 5, { price: 9250 * 3 });
      await send(page);
      await split(page, 3);
      await payPart(page);
      await shot(page, 'ticket-sent-split-paid');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });
  });
}

/** True when the two boxes share any area. */
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`a table split in 3 at ${tag}: every part and Imprimir whole, the part label clear of Cobrar (#1190)`, async ({
    page,
  }) => {
    await seat(page, size, 1, { price: 9250 * 3 });
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
    await sheet.getByRole('button', { name: '3 partes' }).click();
    await expect(checks(page).getByRole('listitem')).toHaveCount(3);
    await shot(page, 'split-3');

    // Every part and its button lie whole inside the bar (the bar itself inside the window).
    const bar = checks(page);
    const barBox = await bar.boundingBox();
    expect(barBox).not.toBeNull();
    expect((barBox?.x ?? 0) + (barBox?.width ?? 0)).toBeLessThanOrEqual(size.width);
    const list = await bar.getByRole('list').boundingBox();
    for (let i = 0; i < 3; i += 1) {
      const item = checks(page).getByRole('listitem').nth(i);
      const item_ = await item.boundingBox();
      const print = await item.getByRole('button', { name: 'Imprimir' }).boundingBox();
      for (const [what, box] of [
        ['part', item_],
        ['Imprimir', print],
      ] as const) {
        expect(box, `${what} ${String(i + 1)}`).not.toBeNull();
        expect(box?.x ?? 0, `${what} ${String(i + 1)}: left`).toBeGreaterThanOrEqual(
          (list?.x ?? 0) - 1,
        );
        expect(
          (box?.x ?? 0) + (box?.width ?? 0),
          `${what} ${String(i + 1)}: right`,
        ).toBeLessThanOrEqual((list?.x ?? 0) + (list?.width ?? 0) + 1);
      }
    }
    // The bar does not scroll sideways: nothing is hidden behind its edge.
    expect(
      await bar.getByRole('list').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);

    // Cobrar says the part under its amount: the part's label and the word do not overlap.
    const pay = page.locator('.pos-pay-button');
    await expect(pay).toContainText('Parte 1 de 3');
    const parts = await pay.evaluate((button) => {
      const part = button.querySelector('.pos-pay-part')?.getBoundingClientRect();
      const word = document.createRange();
      const text = [...button.childNodes].find(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').includes('Cobrar'),
      );
      if (part === undefined || text === undefined) return null;
      word.selectNodeContents(text);
      const w = word.getBoundingClientRect();
      const amount = button.querySelector('span')?.getBoundingClientRect();
      const box = (r: DOMRect | undefined) =>
        r === undefined ? null : { x: r.x, y: r.y, width: r.width, height: r.height };
      return { part: box(part), word: box(w), amount: box(amount) };
    });
    expect(parts?.part).not.toBeNull();
    expect(parts?.word).not.toBeNull();
    if (parts?.part != null && parts.word != null) {
      expect(overlap(parts.part, parts.word), 'the part label covers the word Cobrar').toBe(false);
    }
    if (parts?.part != null && parts.amount != null) {
      expect(overlap(parts.part, parts.amount), 'the part label covers the amount').toBe(false);
    }
    const box = await pay.boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size.height);

    // The label sits inside the button with air above and below, as large as the foot's small
    // print and in the button's own colour (white on green, not the foot's muted grey).
    const label = await pay.evaluate((button) => {
      const el = button.querySelector('.pos-pay-part');
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        above: r.top - b.top,
        below: b.bottom - r.bottom,
        size: Number.parseFloat(style.fontSize),
        sameColour: style.color === getComputedStyle(button).color,
      };
    });
    expect(label).not.toBeNull();
    expect(label?.below ?? 0, 'air under the label').toBeGreaterThanOrEqual(5);
    expect(label?.above ?? 0, 'air over the label').toBeGreaterThanOrEqual(5);
    expect(label?.size ?? 0, 'label size').toBeGreaterThanOrEqual(13);
    expect(label?.sameColour, 'label has the colour of the button text').toBe(true);
  });
}

test('a short landscape window keeps the ticket 440 px tall (the panel scrolls instead)', async ({
  page,
}) => {
  await seat(page, { width: 1180, height: 600 }, 5);
  const box = await ticket(page).boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(439);
  // The panel scrolls to the foot: Cobrar is reachable.
  const pay = page.getByRole('button', { name: /^Cobrar/ });
  await pay.scrollIntoViewIfNeeded();
  await expect(pay).toBeInViewport({ ratio: 1 });
});

test('a portrait tablet keeps the ticket as a panel under the menu (#1191)', async ({ page }) => {
  await seat(page, { width: 800, height: 1280 }, 5);
  const [menuBox, ticketBox] = [await menu(page).boundingBox(), await ticket(page).boundingBox()];
  expect(ticketBox?.y ?? 0).toBeGreaterThanOrEqual((menuBox?.y ?? 0) + (menuBox?.height ?? 0) - 1);
});

test('the phone selects a line like a tablet (one set of buttons, #1306), and shows one split button (#1191)', async ({
  page,
}) => {
  await seat(page, { width: 390, height: 844 }, 3);
  const info = await page.evaluate(() => ({
    lines: document.querySelectorAll('.pos-tline-main').length,
    roles: document.querySelectorAll('.pos-tline-main[role]').length,
    visibleSplit: [...document.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Dividir cuenta' && b.getClientRects().length > 0,
    ).length,
  }));
  expect(info.lines).toBe(3);
  expect(info.roles).toBe(3);
  expect(info.visibleSplit).toBeLessThanOrEqual(1);
});
