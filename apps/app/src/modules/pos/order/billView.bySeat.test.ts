import type { DecimalString } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitBySeat } from '../../../local/splitDocs';
import { billView } from './billView';

/** #1369 item 6: a check split by seat, paid in part, shows its shared part and what is left. */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TIPS = ['10'] as DecimalString[];

describe('the bill of a check split by seat that was paid in part (#1369)', () => {
  it('shows the shared part, Pagado and Por pagar, which make the check total', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
      ana(),
    );
    const order = addLine(
      addLine(addLine(empty, { item: GRINGA, seat: 1 }, ana(1)), { item: PASTOR, seat: 2 }, ana(2)),
      { item: AGUA },
      ana(3),
    );
    const split = splitBySeat(order, ana(4));
    const [first] = [...split.checks].sort((a, b) => a.seq - b.seq);
    const paid = addPayment(
      split,
      { checkId: first?.id ?? '', method: 'cash', amount: 3000, tip: 0, tendered: 3000 },
      ana(5),
      id(700),
    );
    const view = billView(paid, first?.id, TIPS);
    // the gringa $65.00 and half the $30.00 water
    expect(view.total).toBe(8000);
    expect(view.shared).toEqual({ checks: 2, names: [AGUA.name], amount: 1500 });
    expect(view.balance).toEqual({ paid: 3000, due: 5000 });
    expect((view.balance?.paid ?? 0) + (view.balance?.due ?? 0)).toBe(view.total);
  });
});
