import { centavos, decimal, type Order, type PosSnapshot, type Totals } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { addLine, addPayment, openOrder, sendLines } from '@tamal/pos-documents';
import type { Page } from '@playwright/test';
import { es, formatCentavos } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  category,
  clippedText,
  dish,
  itemSheet,
  line,
  openFloor,
  openTable,
  settled,
  snapshotOf,
  stickingOut,
  table,
  tapAnyway,
  ticket,
  toFloor,
  tooSmall,
  withSnapshot,
} from './pos';

/**
 * The order screen (#165) in a real browser, against the mock API: the menu by category and
 * by search, dishes with required and optional options, quantity, seat and note, the ticket
 * with what was sent and what was not, changing and taking off what was not sent, and totals
 * that are the ones `@tamal/money` gives. Also with no network, with the keyboard alone, and
 * at every size.
 */

interface Wanted {
  name: string;
  options?: string[];
  qty?: number;
}

/**
 * What the money rules say an order of these dishes adds up to: the same dishes put on an
 * order with the write layer's own functions, and computed by `@tamal/money`.
 */
function totalsOf(served: PosSnapshot, wanted: readonly Wanted[]): Totals {
  const actor = { by: crypto.randomUUID(), deviceId: crypto.randomUUID(), now: Date.now() };
  let order = openOrder({ location: served.location, folio: 'X-0001', channel: 'counter' }, actor);
  for (const { name, options = [], qty = 1 } of wanted) {
    const item = served.menu_items.find((each) => each.name === name);
    if (!item) throw new Error(`the demo menu has no ${name}`);
    const groups = served.modifier_groups.filter((group) =>
      (item.modifier_group_ids ?? []).includes(group.id),
    );
    const optionIds = options.map((option) => {
      const found = groups.flatMap((group) => group.options).find((each) => each.name === option);
      if (!found) throw new Error(`${name} has no option ${option}`);
      return { optionId: found.id };
    });
    order = addLine(order, { item, groups, options: optionIds, qty: decimal(String(qty)) }, actor);
  }
  return computeOrder(order).totals;
}

/** The total and the tax the ticket shows are these, to the centavo. */
async function expectTotals(page: Page, totals: Totals): Promise<void> {
  const shown = (await ticket(page)).locator('.pos-totals');
  await expect(shown.locator('.is-total dd')).toHaveText(formatCentavos(totals.total));
  await expect(shown.locator('div', { hasText: es.pos.ticket.tax }).locator('dd')).toHaveText(
    formatCentavos(totals.tax),
  );
}

/** What the order screen tells a screen reader after a dish is added. */
const said = (page: Page) => page.locator('.screen > p[role="status"]');

const addButton = (page: Page) =>
  page.getByRole('dialog').getByRole('button', { name: new RegExp(`^${es.pos.item.add}`) });

test.describe('taking an order', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('a dish with no options is one tap; the ticket and the total follow', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, '1', 2);

    await dish(page, 'Quesadilla').click();
    // Nothing is put over the screen for it: the number on the dish and the ticket say it.
    // A screen reader is told.
    await expect(said(page)).toHaveText(es.pos.ticket.added('1', 'Quesadilla'));
    await expect(page.locator('.toast')).toHaveCount(0);
    const bill = await ticket(page);
    await expect(line(bill, 'Quesadilla')).toContainText(formatCentavos(4500));
    await expect(bill.getByRole('heading', { level: 3 })).toContainText(es.pos.ticket.toSend);
    await expectTotals(page, totalsOf(served, [{ name: 'Quesadilla' }]));

    // The same dish again is counted on the same line, and on its button in the menu.
    await dish(page, 'Quesadilla').click();
    await dish(page, 'Quesadilla').click();
    await expect(said(page)).toHaveText(es.pos.ticket.added('3', 'Quesadilla'));
    await expect(bill.locator('.pos-line')).toHaveCount(1);
    await expect(line(bill, 'Quesadilla').locator('.pos-line-qty')).toContainText('3');
    await expect(dish(page, 'Quesadilla').locator('.pos-item-badge')).toContainText('3');
    await expectTotals(page, totalsOf(served, [{ name: 'Quesadilla', qty: 3 }]));

    // The floor shows the amount and that something waits to be sent.
    await toFloor(page);
    await expect(table(page, '1')).toContainText(formatCentavos(13500));
    await expect(table(page, '1')).toContainText(es.pos.unsent(1));
  });

  test('a dish with a required option cannot be added without choosing: three taps', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, '2', 2);
    await category(page, 'Bebidas');
    await expect(dish(page, 'Agua de horchata')).toContainText(es.pos.menu.choose(['Tamaño']));

    // Tap one: the dish. It asks, instead of adding.
    await dish(page, 'Agua de horchata').click();
    const sheet = itemSheet(page, 'Agua de horchata');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(es.pos.item.rule(1, 1))).toBeVisible();
    const submit = sheet.locator('.pos-sheet-submit');
    await expect(submit).toHaveText(es.pos.menu.choose(['Tamaño']));
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    // Not a dead button: it adds nothing and goes to what is missing.
    await tapAnyway(submit);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('radio', { name: /^Chica/ })).toBeFocused();

    // Tap two: the size. Tap three: add.
    await sheet.getByRole('radio', { name: /^Grande/ }).check();
    await expect(submit).toContainText(formatCentavos(4000));
    await submit.click();
    await expect(sheet).toHaveCount(0);

    const bill = await ticket(page);
    await expect(line(bill, 'Agua de horchata')).toContainText('Grande +$10.00');
    await expect(line(bill, 'Agua de horchata')).toContainText(formatCentavos(4000));
    await expectTotals(page, totalsOf(served, [{ name: 'Agua de horchata', options: ['Grande'] }]));
  });

  test('options change the price; a note, a seat and a quantity go with the line', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, '3', 4);

    await dish(page, 'Taco al pastor').click();
    const sheet = itemSheet(page, 'Taco al pastor');
    await sheet.getByRole('radio', { name: /^Harina/ }).check();
    await expect(sheet.getByRole('radio', { name: /^Maíz/ })).not.toBeChecked();
    await sheet.getByRole('checkbox', { name: /^Queso/ }).check();
    await sheet.getByRole('checkbox', { name: /^Aguacate/ }).check();
    await sheet.getByRole('checkbox', { name: /^Aguacate/ }).uncheck();
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    const note = sheet.getByRole('textbox', { name: es.pos.item.noteFor('Cocina') });
    await expect(note).toHaveValue('Sin cebolla');
    await note.fill('Sin cebolla, salsa aparte');
    // Four guests: four seats to choose from.
    const seats = sheet.getByRole('group', { name: es.pos.item.seat });
    await expect(seats.getByRole('button')).toHaveCount(5);
    await seats.getByRole('button', { name: es.pos.item.seatSpoken(2) }).click();
    await sheet.getByRole('button', { name: es.pos.item.more }).click();
    await sheet.getByRole('button', { name: es.pos.item.more }).click();
    await sheet.getByRole('button', { name: es.pos.item.less }).click();

    const wanted = [{ name: 'Taco al pastor', options: ['Harina', 'Queso'], qty: 2 }];
    const totals = totalsOf(served, wanted);
    // 2 x (28.00 + 5.00 + 15.00)
    expect(totals.total).toBe(9600);
    await expect(addButton(page)).toContainText(formatCentavos(totals.total));
    await addButton(page).click();

    const taco = line(await ticket(page), 'Taco al pastor');
    await expect(taco.locator('.pos-line-qty')).toContainText('2');
    await expect(taco).toContainText('Harina +$5.00 · Queso +$15.00');
    await expect(taco).toContainText('“Sin cebolla, salsa aparte”');
    await expect(taco).toContainText(es.pos.ticket.seat(2));
    await expect(taco).toContainText(formatCentavos(9600));
    await expectTotals(page, totals);
  });

  test('a line not sent can be changed: its options, its note, how many', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, '5', 2);
    await dish(page, 'Taco de asada').click();
    await itemSheet(page, 'Taco de asada').getByRole('radio', { name: /^Maíz/ }).check();
    await addButton(page).click();
    await dish(page, 'Quesadilla').click();

    const bill = await ticket(page);
    await line(bill, 'Taco de asada')
      .getByRole('button', { name: es.pos.ticket.editSpoken('Taco de asada') })
      .click();
    const sheet = itemSheet(page, 'Taco de asada');
    // It opens with what the line has.
    await expect(sheet.getByRole('radio', { name: /^Maíz/ })).toBeChecked();
    await sheet.getByRole('radio', { name: /^Harina/ }).check();
    await sheet.getByRole('checkbox', { name: /^Aguacate/ }).check();
    await sheet.getByRole('button', { name: 'Bien dorado' }).click();
    await sheet.getByRole('button', { name: es.pos.item.more }).click();
    await sheet.getByRole('button', { name: new RegExp(`^${es.pos.item.save}`) }).click();
    await expect(sheet).toHaveCount(0);

    const rows = (await ticket(page)).locator('.pos-line');
    // Still two lines, and the taco is still the first: a change does not move it.
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Taco de asada');
    await expect(rows.first()).toContainText('Harina +$5.00 · Aguacate +$20.00');
    await expect(rows.first()).toContainText('“Bien dorado”');
    await expect(rows.first().locator('.pos-line-qty')).toContainText('2');
    await expectTotals(
      page,
      totalsOf(served, [
        { name: 'Taco de asada', options: ['Harina', 'Aguacate'], qty: 2 },
        { name: 'Quesadilla' },
      ]),
    );
  });

  test('one more, one less: every fast tap counts, and never below one', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, '6', 2);
    await category(page, 'Bebidas');
    await dish(page, 'Cerveza').click();
    await category(page, 'Postres');
    await dish(page, 'Flan napolitano').click();

    const bill = await ticket(page);
    const beer = line(bill, 'Cerveza');
    const less = beer.getByRole('button', { name: es.pos.ticket.oneLess('Cerveza') });
    const more = beer.getByRole('button', { name: es.pos.ticket.oneMore('Cerveza') });
    await expect(less).toBeDisabled();

    // Nine taps as fast as the browser can make them, without waiting for the screen.
    await more.evaluate((button: HTMLButtonElement) => {
      for (let tap = 0; tap < 9; tap += 1) button.click();
    });
    await expect(beer.locator('.pos-stepper-value')).toHaveText('10');
    await less.evaluate((button: HTMLButtonElement) => {
      for (let tap = 0; tap < 4; tap += 1) button.click();
    });
    await expect(beer.locator('.pos-stepper-value')).toHaveText('6');
    // The beer was first and stays first.
    await expect(bill.locator('.pos-line').first()).toContainText('Cerveza');
    await expectTotals(
      page,
      totalsOf(served, [{ name: 'Cerveza', qty: 6 }, { name: 'Flan napolitano' }]),
    );
  });

  test('a line not sent can be taken off, and put back', async ({ page, request }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await openTable(page, 'T1', 2);
    await dish(page, 'Quesadilla').click();
    await category(page, 'Postres');
    await dish(page, 'Flan napolitano').click();
    await dish(page, 'Flan napolitano').click();

    const bill = await ticket(page);
    await line(bill, 'Flan napolitano')
      .getByRole('button', { name: es.pos.ticket.remove('Flan napolitano') })
      .click();
    await expect(line(bill, 'Flan napolitano')).toHaveCount(0);
    await expectTotals(page, totalsOf(served, [{ name: 'Quesadilla' }]));
    await expect(dish(page, 'Flan napolitano').locator('.pos-item-badge')).toHaveCount(0);

    const toast = page.locator('.toast');
    await expect(toast).toContainText(es.pos.ticket.removed('Flan napolitano'));
    await toast.getByRole('button', { name: es.pos.ticket.undo }).click();
    await expect(line(bill, 'Flan napolitano').locator('.pos-line-qty')).toContainText('2');
    await expectTotals(
      page,
      totalsOf(served, [{ name: 'Quesadilla' }, { name: 'Flan napolitano', qty: 2 }]),
    );
  });

  test('a dish added with one tap gets its extras and its note from its line', async ({ page }) => {
    await openFloor(page);
    await openTable(page, 'T2', 2);
    // Its options can all be skipped: one tap adds it, and "Editar" on its line has them.
    await dish(page, 'Gringa').click();
    const bill = await ticket(page);
    await line(bill, 'Gringa')
      .getByRole('button', { name: es.pos.ticket.editSpoken('Gringa') })
      .click();
    const sheet = itemSheet(page, 'Gringa');
    await sheet.getByRole('checkbox', { name: /^Queso/ }).check();
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    await sheet.getByRole('button', { name: new RegExp(`^${es.pos.item.save}`) }).click();
    await expect(bill.locator('.pos-line')).toHaveCount(1);
    await expect(line(bill, 'Gringa')).toContainText('Queso +$15.00');
    await expect(line(bill, 'Gringa')).toContainText('“Sin cebolla”');
  });

  test('a dish tapped the instant before leaving stays, and so does its table', async ({
    page,
  }) => {
    await openFloor(page);
    await openTable(page, '6', 2);
    await expect(dish(page, 'Quesadilla')).toBeVisible();
    // The dish and the arrow in the same instant: the screen has not drawn the dish yet.
    await page.evaluate((back) => {
      const dishes = [...document.querySelectorAll<HTMLElement>('.pos-item')];
      // (By its text in the page, not as drawn: a dish that has not been painted yet has none.)
      dishes.find((each) => each.textContent.includes('Quesadilla'))?.click();
      document.querySelector<HTMLElement>(`button[aria-label="${back}"]`)?.click();
    }, es.pos.orderState.backToFloor);
    await expect(page.getByRole('heading', { level: 1, name: 'Mesas' })).toBeVisible();
    await expect(table(page, '6')).toContainText(es.pos.stage.open);
    await expect(table(page, '6')).toContainText(formatCentavos(4500));
    await expect(page.locator('.toast')).toHaveCount(0);
  });

  test('a dish tapped and taken off leaves nothing: going back frees the table', async ({
    page,
  }) => {
    await openFloor(page);
    await openTable(page, '5', 2);
    await dish(page, 'Quesadilla').click();
    const bill = await ticket(page);
    await line(bill, 'Quesadilla')
      .getByRole('button', { name: es.pos.ticket.remove('Quesadilla') })
      .click();
    await expect(bill.locator('.pos-line')).toHaveCount(0);
    await page.getByRole('button', { name: es.pos.orderState.backToFloor }).click();
    await expect(table(page, '5')).toContainText(es.pos.stage.free);
    // "Deshacer" left with the order: the message now on screen is the one about the table.
    await expect(page.locator('.toast')).toContainText(es.pos.floor.freed('Mesa 5'));
    await expect(page.getByRole('button', { name: es.pos.ticket.undo })).toHaveCount(0);
  });

  test('one message takes the place of another: there is never more than one', async ({ page }) => {
    await openFloor(page);
    await openTable(page, '3', 2);
    // Dishes as fast as a hand goes: no message at all.
    for (let tap = 0; tap < 4; tap += 1) await dish(page, 'Quesadilla').click();
    await expect(dish(page, 'Quesadilla').locator('.pos-item-badge')).toContainText('4');
    await expect(page.locator('.toast')).toHaveCount(0);

    // Three things that do say something, one after the other.
    const bill = await ticket(page);
    await bill.getByRole('button', { name: es.pos.ticket.sendCount(1) }).click();
    await bill.getByRole('button', { name: es.pos.ticket.discountAction }).click();
    await bill.getByRole('button', { name: es.pos.ticket.askBill }).click();
    await expect(page.locator('.toast')).toHaveCount(1);
    await expect(page.locator('.toast')).toContainText(es.pos.ticket.later.bill);
  });

  test('search finds a dish in any category, forgiving accents and capitals', async ({ page }) => {
    await withSnapshot(page, (snapshot) => {
      const flan = snapshot.menu_items.find((item) => item.name === 'Flan napolitano');
      if (flan) flan.name = 'Piña asada con crema';
    });
    await openFloor(page);
    await openTable(page, '1', 2);
    const search = page.getByRole('searchbox', { name: es.pos.menu.searchLabel });

    await search.fill('pina');
    await expect(page.locator('.pos-item')).toHaveCount(1);
    await expect(dish(page, 'Piña asada con crema')).toBeVisible();
    await search.fill('ASADA');
    // Two dishes, from two categories, in the order the menu has them.
    await expect(page.locator('.pos-item b')).toHaveText(['Taco de asada', 'Piña asada con crema']);
    await expect(page.locator('.pos-menu-tools [role="status"]')).toHaveText(
      es.pos.menu.results(2),
    );

    await search.fill('zzz');
    await expect(page.getByText(es.pos.menu.noResultsTitle('zzz'))).toBeVisible();
    await page.locator('.pos-items-empty').getByRole('button').click();
    await expect(search).toHaveValue('');
    await expect(dish(page, 'Taco al pastor')).toBeVisible();

    // Choosing a category leaves the search.
    await search.fill('cerv');
    await expect(dish(page, 'Cerveza')).toBeVisible();
    await category(page, 'Postres');
    await expect(search).toHaveValue('');
    await expect(dish(page, 'Piña asada con crema')).toBeVisible();
    await expect(dish(page, 'Cerveza')).toHaveCount(0);
  });

  test('a dish the manager marked as sold out is shown, and is not added', async ({ page }) => {
    await withSnapshot(page, (snapshot) => {
      const out = snapshot.menu_items.find((item) => item.name === 'Quesadilla');
      if (out) out.is_available = false;
    });
    await openFloor(page);
    await openTable(page, '1', 2);
    const out = dish(page, 'Quesadilla');
    await expect(out).toContainText(es.pos.menu.soldOut);
    await expect(out).toHaveAttribute('aria-disabled', 'true');
    await tapAnyway(out);
    await expect(page.locator('.toast')).toContainText(es.pos.menu.soldOutToast('Quesadilla'));
    await expect((await ticket(page)).locator('.pos-line')).toHaveCount(0);
  });

  test('what was sent is shown apart, with what was cancelled; the next steps say they are not built', async ({
    page,
    request,
  }) => {
    // An order of its own with the demo order's lines: three sent, one cancelled, one waiting.
    // It reaches this device in its snapshot, and no other test sees it.
    const served = await snapshotOf(request);
    const demo = served.open_orders.find((order) => order.folio === 'B-0017');
    if (!demo) throw new Error('the demo has an open order');
    const folio = `S-${String(Date.now()).slice(-6)}`;
    const theirs: Order = {
      ...demo,
      id: crypto.randomUUID(),
      folio,
      channel: 'delivery',
      table_id: null,
      table_label: null,
    };
    await withSnapshot(page, (snapshot) => {
      snapshot.open_orders.push(theirs);
    });
    await openFloor(page);
    await page.locator('.pos-card', { hasText: folio }).first().click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pos.orderTitle.delivery }),
    ).toBeVisible();

    const bill = await ticket(page);
    const groups = bill.getByRole('heading', { level: 3 });
    await expect(groups).toHaveText([
      es.pos.ticket.sent,
      es.pos.dots([es.pos.ticket.toSend, es.pos.ticket.forStation(1, 'Cocina')]),
    ]);
    await expect(line(bill, 'Taco al pastor')).toContainText('Cocina 13:42');
    const cancelled = line(bill, 'Cerveza');
    await expect(cancelled).toContainText(es.pos.ticket.cancelled('13:55'));
    await expect(cancelled).toContainText('El cliente cambió de opinión');
    await expect(cancelled).toContainText(es.pos.ticket.authorizedBy('Marisol'));
    await expect(cancelled).toContainText(es.pos.ticket.wasPrepared);
    // A cancelled line is not a button; one that waits can still be changed.
    await expect(cancelled.getByRole('button')).toHaveCount(0);
    await expect(
      line(bill, 'Flan napolitano').getByRole('button', {
        name: es.pos.ticket.remove('Flan napolitano'),
      }),
    ).toBeVisible();
    await expect(bill.locator('.pos-totals .is-total dd')).toHaveText(
      formatCentavos(demo.totals.total),
    );

    // A sent line: one more of the same, as a new line that waits.
    await line(bill, 'Agua de horchata').click();
    const options = page.getByRole('dialog', {
      name: es.pos.ticket.lineTitle('3', 'Agua de horchata'),
    });
    await options.getByRole('button', { name: new RegExp(`^${es.pos.ticket.repeat}`) }).click();
    await expect(page.locator('.toast')).toContainText(es.pos.ticket.repeated('Agua de horchata'));
    await expect(line(bill, 'Agua de horchata')).toHaveCount(2);
    await expect(line(bill, 'Agua de horchata').last()).toContainText('Grande +$10.00');
    await expect(line(bill, 'Agua de horchata').last().locator('.pos-line-qty')).toContainText('1');

    // Every step that comes after has its button, and the button answers.
    const toast = page.locator('.toast');
    await bill.getByRole('button', { name: es.pos.ticket.sendCount(2) }).click();
    await expect(toast).toContainText(es.pos.ticket.later.send);
    await bill.getByRole('button', { name: es.pos.ticket.askBill }).click();
    await expect(toast).toContainText(es.pos.ticket.later.bill);
    await bill.getByRole('button', { name: es.pos.ticket.discountAction }).click();
    await expect(toast).toContainText(es.pos.ticket.later.discount);
    await line(bill, 'Taco al pastor').click();
    await page.getByRole('dialog').getByRole('button', { name: es.pos.ticket.voidLine }).click();
    await expect(toast).toContainText(es.pos.ticket.later.void);
    // Nothing was sent: the two lines still wait.
    await expect(bill.getByRole('button', { name: es.pos.ticket.sendCount(2) })).toBeVisible();
  });

  test('an order with a payment takes no more dishes, and says why', async ({ page, request }) => {
    const served = await snapshotOf(request);
    const shift = served.open_shifts[0];
    const beer = served.menu_items.find((item) => item.name === 'Cerveza');
    const staff = served.staff.find((person) => person.role === 'cashier');
    if (!shift || !beer || !staff) throw new Error('the demo has a shift, a beer and a cashier');
    const actor = { by: staff.id, deviceId: shift.device_id, now: Date.now() - 60_000 };
    const folio = `P-${String(Date.now()).slice(-6)}`;
    let paid: Order = openOrder({ location: served.location, folio, channel: 'delivery' }, actor);
    paid = addLine(paid, { item: beer, qty: decimal('2') }, actor);
    paid = sendLines(paid, undefined, actor);
    paid = addPayment(paid, { shiftId: shift.id, method: 'card', amount: centavos(5000) }, actor);
    // It reaches this device in its snapshot, and no other test sees it.
    await withSnapshot(page, (snapshot) => {
      snapshot.open_orders.push(paid);
    });

    await openFloor(page, 'cashier');
    const card = page.locator('.pos-card', { hasText: folio }).first();
    await expect(card).toContainText(es.pos.stage.paying);
    await card.click();
    const bill = await ticket(page);
    await expect(bill).toContainText(es.pos.ticket.locked);
    await expect(bill.locator('.pos-totals')).toContainText(es.pos.ticket.paid);
    await expect(bill.locator('.pos-totals .is-due dd')).toHaveText(formatCentavos(6000));
    // A cashier is offered "Cobrar".
    await expect(bill.getByRole('button', { name: es.pos.ticket.pay })).toBeVisible();

    await dish(page, 'Quesadilla').click();
    await expect(page.locator('.toast')).toContainText(es.pos.ticket.locked);
    await expect(bill.locator('.pos-line')).toHaveCount(1);
    // Nor one more of what is on it.
    await line(bill, 'Cerveza').click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: new RegExp(`^${es.pos.ticket.repeat}`) })
      .click();
    await expect(bill.locator('.pos-line')).toHaveCount(1);
    await expect(bill.locator('.pos-totals .is-due dd')).toHaveText(formatCentavos(6000));
  });

  test('with no network, taking an order works; it is saved on the device', async ({
    page,
    context,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);
    await context.setOffline(true);
    await expect(page.locator('.conn')).toContainText(es.connection.offline);

    await openTable(page, '2', 2);
    await dish(page, 'Taco al pastor').click();
    await itemSheet(page, 'Taco al pastor').getByRole('radio', { name: /^Maíz/ }).check();
    await addButton(page).click();
    await dish(page, 'Quesadilla').click();
    const wanted = [{ name: 'Taco al pastor', options: ['Maíz'] }, { name: 'Quesadilla' }];
    await expectTotals(page, totalsOf(served, wanted));
    await expect(page.locator('.conn')).toContainText(es.connection.pending(1));

    // Leaving and coming back: the order is on the device, not in the page.
    await toFloor(page);
    await expect(table(page, '2')).toContainText(formatCentavos(7300));
    await table(page, '2').click();
    await expect((await ticket(page)).locator('.pos-line')).toHaveCount(2);
    await expectTotals(page, totalsOf(served, wanted));
  });
});

test.describe('the order screen with a keyboard', () => {
  test.use({ viewport: SIZES.desktop });

  // Safari on a Mac moves to buttons with Option+Tab unless the person changed a setting.
  let tab = 'Tab';
  test.beforeEach(({ browserName }) => {
    tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  });

  /** Tabs forward until `target` has the focus. Fails if it never gets there. */
  async function tabTo(page: Page, target: ReturnType<Page['locator']>): Promise<void> {
    for (let presses = 0; presses < 60; presses += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press(tab);
    }
    await expect(target).toBeFocused();
  }

  test('takes an order from the search to the ticket without a pointer', async ({ page }) => {
    await openFloor(page);
    await table(page, '1').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press(tab);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Mesa 1' })).toBeVisible();

    // The way back, then the search: the first two stops of the screen.
    const search = page.getByRole('searchbox', { name: es.pos.menu.searchLabel });
    await tabTo(page, search);
    await page.keyboard.type('pastor');
    await expect(page.locator('.pos-item')).toHaveCount(1);
    await tabTo(page, dish(page, 'Taco al pastor'));
    await page.keyboard.press('Enter');

    // The sheet has the focus, and the options are chosen with the keyboard.
    const sheet = itemSheet(page, 'Taco al pastor');
    await expect(sheet).toBeVisible();
    const maiz = sheet.getByRole('radio', { name: /^Maíz/ });
    await tabTo(page, maiz);
    await page.keyboard.press('Space');
    await expect(maiz).toBeChecked();
    await page.keyboard.press('ArrowRight');
    await expect(sheet.getByRole('radio', { name: /^Harina/ })).toBeChecked();
    const queso = sheet.getByRole('checkbox', { name: /^Queso/ });
    await tabTo(page, queso);
    await page.keyboard.press('Space');
    await expect(queso).toBeChecked();
    // The focused option is plainly marked, though the control itself is not seen.
    expect(
      await queso.evaluate(
        (input) => getComputedStyle(input.closest('label') ?? input).outlineStyle,
      ),
    ).not.toBe('none');
    // Enter in the note adds the dish.
    const note = sheet.getByRole('textbox', { name: es.pos.item.noteFor('Cocina') });
    await tabTo(page, note);
    await page.keyboard.type('sin cebolla');
    await page.keyboard.press('Enter');
    await expect(sheet).toHaveCount(0);
    // The focus is back where it was: on the dish.
    await expect(dish(page, 'Taco al pastor')).toBeFocused();

    // On to the ticket: one more, twice. The focus stays on the button it pressed.
    const bill = await ticket(page);
    const more = bill.getByRole('button', { name: es.pos.ticket.oneMore('Taco al pastor') });
    await tabTo(page, more);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(line(bill, 'Taco al pastor').locator('.pos-stepper-value')).toHaveText('3');
    await expect(more).toBeFocused();

    // Edit, and Escape: the sheet closes and the focus returns to "Editar".
    const edit = bill.getByRole('button', { name: es.pos.ticket.editSpoken('Taco al pastor') });
    await tabTo(page, edit);
    await page.keyboard.press('Enter');
    await expect(sheet.getByRole('radio', { name: /^Harina/ })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(edit).toBeFocused();

    // Take it off, and the order is empty again.
    await tabTo(page, bill.getByRole('button', { name: es.pos.ticket.remove('Taco al pastor') }));
    await page.keyboard.press('Enter');
    await expect(bill.locator('.pos-line')).toHaveCount(0);
    await expect(bill).toContainText(es.pos.ticket.emptyTitle);
  });
});

/** A menu that tries the layout: a very long name, a very large price, long option names. */
function awkwardMenu(snapshot: PosSnapshot): void {
  const [taco, asada] = snapshot.menu_items;
  if (!taco || !asada) return;
  taco.name = 'Enchiladas suizas gratinadas con pollo deshebrado, crema de rancho y queso';
  taco.price = centavos(1234567890);
  asada.name = 'Chilaquiles';
  const group = snapshot.modifier_groups.find((each) => taco.modifier_group_ids?.includes(each.id));
  if (group?.options[1]) {
    group.name = 'Tipo de tortilla para acompañar el platillo';
    group.options[1].name = 'Tortilla de harina integral hecha a mano';
    group.options[1].price_delta = centavos(123456789);
  }
}

/** An order with the awkward dish on it, its sheet closed. */
async function awkwardOrder(page: Page): Promise<void> {
  await withSnapshot(page, awkwardMenu);
  await openFloor(page);
  await openTable(page, '1', 4);
  await page.locator('.pos-item').first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('radio').nth(1).check();
  await sheet.getByRole('checkbox').first().check();
  await sheet.getByRole('textbox').fill('Sin cebolla, sin cilantro, bien dorado y la salsa aparte');
  await sheet.locator('.pos-sheet-submit').click();
  await expect(sheet).toHaveCount(0);
  await page.locator('.pos-item').nth(3).click();
}

/** Nothing sticks out, nothing is cut, nothing is too small: here and in each sheet. */
async function expectFits(page: Page): Promise<void> {
  const check = async () => {
    expect(await stickingOut(page)).toEqual([]);
    expect(await tooSmall(page)).toEqual([]);
    expect(await clippedText(page)).toEqual([]);
  };
  await check();
  // The sheet of a dish, with everything it can ask.
  await page.locator('.pos-item').first().click();
  await settled(page.getByRole('dialog'));
  await check();
  await page.getByRole('dialog').getByRole('button', { name: es.common.close }).click();
  // The ticket: beside the menu, or in its sheet.
  await ticket(page);
  await check();
}

test.describe('the order screen at every size', () => {
  for (const size of SIZE_NAMES) {
    test(`${size}: long names and large amounts fit, here and in the sheets`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await awkwardOrder(page);
      const wide = SIZES[size].width >= 760;

      // The ticket is beside the menu where there is room; otherwise behind the bar.
      await expect(page.getByRole('complementary', { name: es.pos.ticket.title })).toBeVisible({
        visible: wide,
      });
      await expect(page.locator('.pos-orderbar')).toBeVisible({ visible: !wide });
      // An order is one task on a phone: its own bar takes the navigation's place.
      await expect(page.locator('.tabbar')).toBeVisible({ visible: false });
      await expect(page.locator('.rail')).toBeVisible({ visible: size !== 'phone' });
      // The categories: a row of chips, or a list at the side of the dishes.
      const [cats, items] = await Promise.all([
        page.locator('.pos-cats').boundingBox(),
        page.locator('.pos-items').boundingBox(),
      ]);
      if (SIZES[size].width >= 960) expect(cats?.x ?? 0).toBeLessThan(items?.x ?? 0);
      else expect(cats?.y ?? 0).toBeLessThan(items?.y ?? 0);

      await expectFits(page);
    });
  }

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 430, height: 932 },
    { width: 700, height: 900 },
    { width: 844, height: 390 },
    { width: 768, height: 1024 },
    { width: 1920, height: 1080 },
  ]) {
    test(`${viewport.width}x${viewport.height}: the order still fits`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await awkwardOrder(page);
      await expectFits(page);
    });
  }

  for (const size of ['phone', 'tabletLandscape'] as const) {
    test(`${size}: text twice as large still fits: it wraps, nothing is cut`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await awkwardOrder(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await expectFits(page);
    });
  }

  test('the smallest phone, text twice as large, a total in the millions: the bar still fits', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await withSnapshot(page, (snapshot) => {
      const dear = snapshot.menu_items.find((item) => item.name === 'Quesadilla');
      if (dear) dear.price = centavos(123456789);
    });
    await openFloor(page);
    await openTable(page, '1', 2);
    await dish(page, 'Quesadilla').click();
    await dish(page, 'Quesadilla').click();
    await category(page, 'Postres');
    await dish(page, 'Flan napolitano').click();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });

    const bar = page.locator('.pos-orderbar');
    await expect(bar).toContainText(es.pos.unsent(2));
    await expect(bar).toContainText('$2,469,183.78');
    await expect(bar).toContainText(es.pos.ticket.sendCount(2));
    expect(await stickingOut(page)).toEqual([]);
    expect(await clippedText(page)).toEqual([]);
    expect(await tooSmall(page)).toEqual([]);
    // Both buttons whole on the screen, one under the other when they do not fit side by side.
    for (const button of await bar.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(320);
      expect((box?.y ?? 0) + (box?.height ?? 999)).toBeLessThanOrEqual(568);
    }
    // The amount is whole, on one line: it went under the count instead of breaking.
    const amount = bar.locator('.pos-orderbar-sum .num');
    const lines = await amount.evaluate(
      (element) =>
        element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).fontSize),
    );
    expect(lines).toBeLessThan(1.6);
    // And the menu still has room above the bar to be tapped.
    const first = await page.locator('.pos-item').first().boundingBox();
    const top = (await bar.boundingBox())?.y ?? 0;
    expect((first?.y ?? 999) + 48).toBeLessThanOrEqual(top);
  });

  test('the on-screen keyboard does not cover the note being typed', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await openFloor(page);
    await openTable(page, '1', 2);
    await dish(page, 'Taco al pastor').click();
    const sheet = itemSheet(page, 'Taco al pastor');
    await settled(sheet);
    const note = sheet.getByRole('textbox', { name: es.pos.item.noteFor('Cocina') });
    await note.focus();

    // A keyboard comes up over the bottom 336 px: the page is as tall as before, less is seen.
    const keyboard = 336;
    await page.evaluate((covered) => {
      const viewport = window.visualViewport;
      if (!viewport) throw new Error('this browser has no visual viewport');
      Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - covered });
      viewport.dispatchEvent(new Event('resize'));
    }, keyboard);

    const visible = SIZES.phone.height - keyboard;
    await expect
      .poll(async () => {
        const box = await note.boundingBox();
        return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
      })
      .toBeLessThanOrEqual(visible);
    // The whole sheet stands on the keyboard, its button included.
    const submit = await sheet.locator('.pos-sheet-submit').boundingBox();
    expect((submit?.y ?? 0) + (submit?.height ?? 0)).toBeLessThanOrEqual(visible);
    const top = await sheet.locator('.sheet-head').boundingBox();
    expect(top?.y ?? -1).toBeGreaterThanOrEqual(0);
  });

  test('on a phone with a home indicator, the bar of the order stays above it', async ({
    page,
  }) => {
    await page.setViewportSize(SIZES.phone);
    await openFloor(page);
    await openTable(page, '1', 2);
    await dish(page, 'Quesadilla').click();
    // Capacitor gives the safe areas to the page as these variables (tokens.css).
    const insets = { top: 59, bottom: 34 };
    await page.evaluate((safe) => {
      for (const [side, px] of Object.entries(safe)) {
        document.documentElement.style.setProperty(`--safe-area-inset-${side}`, `${px}px`);
      }
    }, insets);
    const limit = SIZES.phone.height - insets.bottom;
    for (const button of await page.locator('.pos-orderbar button').all()) {
      const box = await button.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(limit);
    }
    // The way back is under the status bar, not behind it.
    const back = await page
      .getByRole('button', { name: es.pos.orderState.backToFloor })
      .boundingBox();
    expect(back?.y ?? 0).toBeGreaterThanOrEqual(insets.top);
    // And so are the buttons at the foot of the ticket's sheet.
    const sheet = await ticket(page);
    for (const button of await sheet.locator('.pos-ticket-actions button').all()) {
      const box = await button.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(limit);
    }
  });

  test('a search with the keyboard up: the field is at the top, never under it', async ({
    page,
  }) => {
    await page.setViewportSize(SIZES.phone);
    await openFloor(page);
    await openTable(page, '1', 2);
    const box = await page.getByRole('searchbox', { name: es.pos.menu.searchLabel }).boundingBox();
    // An on-screen keyboard takes about the lower half of a phone.
    expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThan(SIZES.phone.height / 2);
  });
});
