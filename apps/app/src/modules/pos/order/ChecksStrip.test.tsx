import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitEqual } from '../../../local/splitDocs';
import { ChecksStrip } from './ChecksStrip';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

/** Two parts of $45.00, the second paid, then another tablet's split drops it (#1054 item 3). */
function dropped(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '3' } },
    ana(),
  );
  const split = splitEqual(
    addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)),
    2,
    ana(3),
  );
  const second = split.checks.find((check) => check.seq === 2);
  if (second === undefined) throw new Error('no second check');
  const paid = addPayment(
    split,
    { checkId: second.id, method: 'cash', amount: 4500, tip: 0, tendered: 4500 },
    ana(4),
    id(700),
  );
  return computeOrder({
    ...paid,
    split_mode: 'by_item',
    checks: paid.checks.map((check) => ({
      ...check,
      equal_part: null,
      ...(check.seq === 2 ? { in_split: false } : {}),
    })),
    lines: (paid.lines ?? []).map((line) => ({ ...line })),
  });
}

const html = (order: Order) =>
  renderToStaticMarkup(
    <ChecksStrip order={order} onPrint={() => undefined} onSplit={() => undefined} busy={false} />,
  );

describe('the checks strip with a check a later split dropped', () => {
  it('lists the leftover line, never "Cuenta 1 de 1", and never offers to change a locked split', () => {
    const markup = html(dropped());
    expect(markup).toContain('Cuenta anterior');
    expect(markup).not.toContain('Cuenta 1 de 1');
    expect(markup).toContain('Cuenta 1');
    expect(markup).not.toContain('Cambiar división');
    expect(markup).toContain('Ver división');
  });
});
