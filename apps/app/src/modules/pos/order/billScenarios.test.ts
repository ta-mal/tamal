import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from '../../../local/orderDocs';
import { payableChecks } from '../../../local/leftoverChecks';
import { addPayment } from '../../../local/paymentDocs';
import { splitEqual } from '../../../local/splitDocs';
import { amountLeft } from '../orders';
import { billView } from './billView';

// #1262 (blind round 5): the bill a guest reads says which table, one row per dish, and after a
// part payment what is paid and what is left, the figure Cobrar asks.
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

const fresh = () =>
  openOrder({ location: LOCATION, folio: 'C-0002', table: { id: id(403), label: '2' } }, ana());
const lineIds = (order: Order): string[] => (order.lines ?? []).map((line) => line.id);

/** Tacos x3 and a gringa sent; then the same tacos again in a second round, also sent. */
function twoRounds(): Order {
  const first = addLine(
    addLine(fresh(), { item: PASTOR, qty: 3 }, ana(1)),
    { item: GRINGA },
    ana(2),
  );
  const sentFirst = sendLines(first, lineIds(first), null, ana(3));
  const again = addLine(sentFirst, { item: PASTOR, qty: 3 }, ana(4));
  return sendLines(again, lineIds(again), null, ana(5));
}

describe('the bill says which table (#1262)', () => {
  it('names the table, not only the folio', () => {
    expect(billView(fresh(), undefined, []).destination).toBe('Mesa 2');
  });
});

describe('the bill merges a repeated dish (#1262)', () => {
  it('one row for the same dish sent in two rounds, with the quantity and amount added up', () => {
    const order = twoRounds();
    const view = billView(order, undefined, []);
    expect(view.rows.map((row) => row.name)).toEqual([PASTOR.name, GRINGA.name]);
    const [tacos] = view.rows;
    expect(tacos?.qty).toBe('6');
    const lines = (order.lines ?? []).filter((line) => line.menu_item_id === PASTOR.id);
    expect(lines).toHaveLength(2);
    expect(tacos?.gross).toBe(lines.reduce((sum, line) => sum + line.amounts.gross, 0));
    // Merging changes no money: the rows still add up to what the order carries.
    const rowsSum = view.rows.reduce((sum, row) => sum + row.gross, 0);
    expect(rowsSum).toBe(order.totals.subtotal + order.totals.tax + order.totals.discount);
    expect(view.total).toBe(order.totals.total);
  });

  it('keeps a sent dish and the same dish not yet sent apart, and counts both in the total', () => {
    const one = addLine(fresh(), { item: PASTOR }, ana(1));
    const withDraft = addLine(sendLines(one, lineIds(one), null, ana(2)), { item: PASTOR }, ana(3));
    const view = billView(withDraft, undefined, []);
    expect(view.rows.map((row) => row.unsent)).toEqual([false, true]);
    expect(view.total).toBe(withDraft.totals.total);
  });
});

describe('the bill after a part payment (#1262)', () => {
  /** Three tacos and a gringa ($140.00) in 3 equal parts: 4667, 4667, 4666; part 1 paid. */
  function partOnePaid(): { order: Order; checkIds: string[] } {
    const order = splitEqual(
      addLine(addLine(fresh(), { item: PASTOR, qty: 3 }, ana(1)), { item: GRINGA }, ana(2)),
      3,
      ana(3),
    );
    const [one] = [...order.checks].sort((a, b) => a.seq - b.seq);
    if (one === undefined) throw new Error('no first check');
    const paid = addPayment(
      order,
      {
        checkId: one.id,
        method: 'cash',
        amount: one.totals.due,
        tip: 0,
        tendered: one.totals.due,
      },
      ana(4),
      SHIFT,
    );
    return { order: paid, checkIds: order.checks.map((check) => check.id) };
  }

  it('the whole bill still says the table total, and what is paid and what is left', () => {
    const { order } = partOnePaid();
    const view = billView(order, undefined, []);
    expect(view.total).toBe(order.totals.total);
    expect(view.balance).toEqual({ paid: order.totals.paid, due: order.totals.total - 4667 });
    expect(view.balance?.paid).toBe(4667);
  });

  it('what is left is what Cobrar asks of the checks still unpaid', () => {
    const { order } = partOnePaid();
    const view = billView(order, undefined, []);
    const asked = payableChecks(order).reduce((sum, check) => sum + check.totals.due, 0);
    expect(view.balance?.due).toBe(asked);
    expect(view.balance?.due).toBe(amountLeft(order));
  });

  it('the bill of the paid part says paid and nothing left; the next part has no balance', () => {
    const { order } = partOnePaid();
    const [one, two] = [...order.checks].sort((a, b) => a.seq - b.seq);
    if (one === undefined || two === undefined) throw new Error('no checks');
    expect(billView(order, one.id, []).balance).toEqual({ paid: 4667, due: 0 });
    expect(billView(order, two.id, []).balance).toBeNull();
    expect(billView(order, two.id, []).total).toBe(4667);
  });

  it('an order nobody paid has no balance', () => {
    expect(billView(fresh(), undefined, []).balance).toBeNull();
  });
});
