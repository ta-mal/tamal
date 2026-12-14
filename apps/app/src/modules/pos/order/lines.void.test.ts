import { describe, expect, it } from 'vitest';
import { addLine, openOrder, removeLine, sendLines, voidLine } from '../../../local/orderDocs';
import { id, LOCATION_ID, PASTOR, GRINGA } from '../../../local/fixtures.testing';
import { ticketRows, voidedRows } from './lines';

const T = Date.parse('2026-12-13T18:00:00Z');
const actor = (n: number) => ({ by: id(300), deviceId: id(900), now: T + n });

describe('the crossed-out lines of a ticket (#168)', () => {
  it('lists the sent lines that were voided, and not the ones taken off before sending', () => {
    let order = openOrder(
      {
        location: {
          id: LOCATION_ID,
          timezone: 'America/Mexico_City',
          business_day_cutoff: '04:00',
        },
        folio: 'A-0001',
        table: { id: id(401), label: '1' },
      },
      actor(0),
    );
    order = addLine(order, { item: PASTOR }, actor(1));
    order = addLine(order, { item: GRINGA }, actor(2));
    const [taco, gringa] = order.lines ?? [];
    order = removeLine(order, gringa?.id ?? '', actor(3));
    order = sendLines(order, [taco?.id ?? ''], null, actor(4));
    order = voidLine(
      order,
      taco?.id ?? '',
      {
        reasonCode: 'x',
        wasPrepared: false,
        authorizedBy: id(301),
        authorizationProof: 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=',
      },
      actor(5),
    );
    expect(voidedRows(order).map((l) => l.id)).toEqual([taco?.id]);
    expect(ticketRows(order)).toEqual([]);
  });
});
