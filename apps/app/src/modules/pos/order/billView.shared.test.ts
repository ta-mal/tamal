import type { DecimalString } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { splitByItem } from '../../../local/splitDocs';
import { billView } from './billView';

/** #1618: the bill of each check shows its part of a dish checks share ("½ Gringa $32.50"). */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-26T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TIPS = ['10'] as DecimalString[];

describe('the bill of a check that shares a dish (#1618)', () => {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  const order = addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
  const [taco, gringa] = order.lines ?? [];
  const split = splitByItem(
    order,
    2,
    new Map([
      [taco?.id ?? '', 1],
      [gringa?.id ?? '', 1],
    ]),
    ana(3),
    new Map([[gringa?.id ?? '', [1, 2]]]),
  );
  const [one, two] = [...split.checks].sort((a, b) => a.seq - b.seq);

  it('lists the shared dish on each check with its part, and the rows make the total', () => {
    const first = billView(split, one?.id, TIPS);
    expect(first.rows.map((r) => [r.share, r.name, r.gross])).toEqual([
      [null, PASTOR.name, 2500],
      ['½', GRINGA.name, 3250],
    ]);
    expect(first.total).toBe(5750);
    const second = billView(split, two?.id, TIPS);
    expect(second.rows.map((r) => [r.share, r.name, r.gross])).toEqual([['½', GRINGA.name, 3250]]);
    expect(second.total).toBe(3250);
    expect(second.tips[0]?.amount).toBe(325);
  });

  it('shows the whole dish on the bill of the whole table', () => {
    const all = billView(split, undefined, TIPS);
    expect(all.rows.map((r) => [r.share, r.gross])).toEqual([
      [null, 2500],
      [null, 6500],
    ]);
  });
});
