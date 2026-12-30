import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { payableChecks } from '../../../local/leftoverChecks';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { groupBills, splitByItem, splitBySeat, splitEqual } from '../../../local/splitDocs';
import { CheckChips } from './CheckChips';
import { joinable, joinPreview } from './join';

/**
 * #1695 (proposed, recommended default, waiter loop r26) "Juntar asientos" in Cobrar: after
 * seats 1 and 2 paid, the four left are offered together, all picked, so "Dividir entre 4" is the
 * next tap.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

/** Six seats ($25, $65, $25, $25, $25, $65) split by seat, seats 1 and 2 paid. */
function sixSeats(paidSeats = 2): Order {
  let order = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '2' } },
    ana(),
  );
  [PASTOR, GRINGA, PASTOR, PASTOR, PASTOR, GRINGA].forEach((item, i) => {
    order = addLine(order, { item, seat: i + 1 }, ana(i + 1));
  });
  order = splitBySeat(order, ana(10));
  const bySeq = [...order.checks].sort((a, b) => a.seq - b.seq);
  for (let seat = 1; seat <= paidSeats; seat += 1) {
    const check = bySeq[seat - 1];
    const due = check?.totals.due ?? 0;
    order = addPayment(
      order,
      { checkId: check?.id ?? '', method: 'cash', amount: due, tip: 0, tendered: due },
      ana(10 + seat),
      id(700),
    );
  }
  return order;
}

function chips(order: Order, joining: ReadonlySet<string> | null): string {
  const checks = payableChecks(order);
  return renderToStaticMarkup(
    <CheckChips
      order={order}
      origins={null}
      checks={checks}
      current={checks[0]?.id ?? ''}
      onPick={() => undefined}
      joining={joining}
      onJoining={() => undefined}
      busy={false}
      onJoin={() => undefined}
    />,
  );
}

describe('Juntar asientos in Cobrar (#1695)', () => {
  it('offers the four seats that have not paid, by their seat names', () => {
    const order = sixSeats();
    expect(joinable(order, payableChecks(order)).map((c) => c.seq)).toEqual([3, 4, 5, 6]);
    const markup = chips(order, null);
    expect(markup).toContain('Juntar asientos');
    expect(markup).toContain('Asiento 3');
    expect(markup).not.toContain('Asiento 1');
  });

  it('picks all four at once and says what each pays', () => {
    const order = sixSeats();
    const four = new Set(joinable(order, payableChecks(order)).map((c) => c.id));
    expect(joinPreview(order, [...four])).toEqual({
      refused: null,
      dues: [3500, 3500, 3500, 3500],
      even: true,
    });
    const markup = chips(order, four);
    expect(markup).toContain('Dividir entre 4 · $35.00 c/u');
    expect(markup).toContain('Toca las cuentas que se juntan.');
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(4);
  });

  it('keeps the seat names once grouped, each owing its equal part', () => {
    const before = sixSeats();
    const four = joinable(before, payableChecks(before)).map((c) => c.id);
    const order = groupBills(before, four, ana(30));
    const markup = chips(order, null);
    expect(markup).toContain('Asiento 6');
    // Already joined: nothing left to join, so the chip is not offered again.
    expect(markup).not.toContain('Juntar asientos');
    expect(payableChecks(order).map((c) => c.totals.due)).toEqual([3500, 3500, 3500, 3500]);
  });

  it('says the checks will not owe the same when one shares a dish with a paid check', () => {
    // By dish: check 1 a $25 taco, check 2 a $25 taco and half a $65 gringa shared with check 3,
    // check 3 its own taco and the other half, paid. Joined, checks 1 and 2 owe $25.00 and $57.50.
    let order = openOrder(
      { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '4' } },
      ana(),
    );
    for (const [i, item] of [PASTOR, PASTOR, GRINGA, PASTOR].entries()) {
      order = addLine(order, { item }, ana(i + 1));
    }
    const [a, b, c, d] = (order.lines ?? []).map((line) => line.id);
    order = splitByItem(
      order,
      3,
      new Map([
        [a ?? '', 1],
        [b ?? '', 2],
        [d ?? '', 3],
      ]),
      ana(10),
      new Map([[c ?? '', [2, 3]]]),
    );
    const third = [...order.checks].sort((x, y) => x.seq - y.seq)[2];
    const due = third?.totals.due ?? 0;
    order = addPayment(
      order,
      { checkId: third?.id ?? '', method: 'cash', amount: due, tip: 0, tendered: due },
      ana(11),
      id(700),
    );
    const two = new Set(joinable(order, payableChecks(order)).map((x) => x.id));
    expect(joinPreview(order, [...two])).toEqual({
      refused: null,
      dues: [2500, 5750],
      even: false,
    });
    const markup = chips(order, two);
    expect(markup).not.toContain('c/u');
    expect(markup).toContain('no quedan iguales: $25.00 · $57.50.');
    expect(markup).toContain('Juntar 2 cuentas');
  });

  it('never offers a check with a payment standing, nor an equal split', () => {
    const order = sixSeats();
    const third = [...order.checks].sort((a, b) => a.seq - b.seq)[2];
    const part = addPayment(
      order,
      { checkId: third?.id ?? '', method: 'cash', amount: 1000, tip: 0, tendered: 1000 },
      ana(40),
      id(700),
    );
    expect(joinable(part, payableChecks(part)).map((c) => c.seq)).toEqual([4, 5, 6]);
    expect(chips(part, new Set())).toContain('Las cuentas que ya tienen un cobro no se juntan.');
    let equal = openOrder(
      { location: LOCATION, folio: 'A-0002', table: { id: id(402), label: '3' } },
      ana(),
    );
    equal = splitEqual(addLine(equal, { item: GRINGA }, ana(1)), 3, ana(2));
    expect(joinable(equal, payableChecks(equal))).toEqual([]);
    expect(chips(equal, null)).not.toContain('Juntar');
  });
});

describe('an equal split names its chips as the strip does (#1859, waiter loop r59)', () => {
  it('says "Parte 1 de 3", never "Cuenta 1"', () => {
    let equal = openOrder(
      { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '4' } },
      ana(),
    );
    equal = splitEqual(addLine(equal, { item: GRINGA }, ana(1)), 3, ana(2));
    const markup = chips(equal, null);
    expect(markup).toContain('Parte 1 de 3');
    expect(markup).toContain('Parte 3 de 3');
    expect(markup).not.toContain('Cuenta 1');
  });
});
