import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Centavos, Order } from '@tamal/api-client';
import { computeOrder, netDuesOf } from '@tamal/money';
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

/** `dropped()` with both dishes on check 1: check 2 holds $45.00 it no longer owes (a credit). */
function credited(): Order {
  const order = dropped();
  const first = order.checks.find((check) => check.seq === 1);
  if (first === undefined) throw new Error('no first check');
  return computeOrder({
    ...order,
    lines: (order.lines ?? []).map((line) => ({ ...line, check_id: first.id })),
  });
}

describe('the checks strip shows what a check still owes (#1058)', () => {
  it('says what is left after the credit of a dropped check, and keeps the check total', () => {
    const order = credited();
    const first = order.checks.find((check) => check.seq === 1);
    const owed = first === undefined ? undefined : netDuesOf(order.checks).get(first.id);
    expect(first?.totals.due).toBe(9000);
    expect(owed).toBe(4500);
    const markup = html(order);
    expect(markup).toContain('$90.00');
    expect(markup).toContain('Por cobrar $45.00');
    // A phone hides only the plain "Por cobrar"; what is left after a credit stays in view.
    expect(markup).toContain('pos-check-credit');
    expect(markup).not.toMatch(/pos-check-owed[^>]*>[^<]*\$45\.00/);
  });

  it('says "Cubierta" when the credit covers the whole check', () => {
    const order = credited();
    const bigger = computeOrder({
      ...order,
      payments: (order.payments ?? []).map((payment) => ({
        ...payment,
        amount: 9000 as Centavos,
        tendered: 9000 as Centavos,
      })),
    });
    const markup = html(bigger);
    expect(markup).toContain('Cubierta');
    expect(markup).not.toContain('Por cobrar $90.00');
  });

  it('shows no amount when nothing is credited', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0004', table: { id: id(404), label: '4' } },
      ana(),
    );
    const plain = splitEqual(
      addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)),
      2,
      ana(3),
    );
    const markup = html(plain);
    expect(markup).toContain('Parte 1<span class="pos-check-of"> de 2</span>');
    expect(markup).toContain('Por cobrar');
    expect(markup).not.toContain('Por cobrar $');
  });
});

describe('the checks strip with a check a later split dropped', () => {
  it('lists the leftover line, never "Cuenta 1 de 1", and never offers to change a locked split', () => {
    const markup = html(dropped());
    expect(markup).toContain('Cuenta anterior');
    expect(markup).not.toContain('Cuenta 1 de 1');
    expect(markup).toContain('Cuenta </span>1');
    expect(markup).not.toContain('Cambiar división');
    expect(markup).toContain('Ver división');
  });
});
