import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitByItem, splitEqual } from '../../../local/splitDocs';
import { ChecksStrip } from './ChecksStrip';

/**
 * #1737 (proposed, recommended default, waiter loop r34): after a split by dish the checks on the
 * strip are buttons; the current one is lit (`aria-pressed`), and a check with a payment standing
 * is not one the waiter orders for.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function table(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0005', table: { id: id(405), label: '5' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

function byDish(): Order {
  const order = table();
  const [first, second] = order.lines ?? [];
  return splitByItem(
    order,
    2,
    new Map([
      [first?.id ?? '', 1],
      [second?.id ?? '', 2],
    ]),
    ana(3),
  );
}

const checkId = (order: Order, seq: number): string =>
  order.checks.find((c) => c.seq === seq)?.id ?? '';

const html = (order: Order, current: string | null) =>
  renderToStaticMarkup(
    <ChecksStrip
      order={order}
      onPrint={() => undefined}
      onSplit={() => undefined}
      busy={false}
      current={current}
      onPick={() => undefined}
    />,
  );

describe('the Cuentas strip picks the current check after a split by dish (#1737)', () => {
  it('makes each check a button and lights the current one', () => {
    const order = byDish();
    const markup = html(order, checkId(order, 2));
    // #2018: "Al centro" first, then each check.
    expect(markup.match(/class="pos-check-text pos-check-pick"/g)).toHaveLength(3);
    expect(markup).toMatch(/aria-pressed="false"[^>]*><span class="pos-check-name"[^>]*>Al centro/);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>.*Cuenta <\/span>1/);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>.*Cuenta <\/span>2/);
  });

  it('puts the word "Cuenta" and the " de 2" in spans of their own, so a narrow strip keeps the number (TM-2333)', () => {
    const order = byDish();
    const markup = html(order, null);
    expect(markup).toContain(
      '<span class="pos-check-word">Cuenta </span>1<span class="pos-check-of"> de 2</span>',
    );
    expect(markup).toContain(
      '<span class="pos-check-word">Cuenta </span>2<span class="pos-check-of"> de 2</span>',
    );
  });

  it('lights Cuenta 1 when nothing was tapped yet', () => {
    const order = byDish();
    const markup = html(order, null);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>(?:(?!aria-pressed).)*Cuenta <\/span>1/);
  });

  it('a check with a payment standing is no button: dishes are not ordered on it', () => {
    const order = byDish();
    const paid = addPayment(
      order,
      { checkId: checkId(order, 1), method: 'card', amount: 1000, tip: 0 },
      ana(4),
      id(700),
    );
    const markup = html(paid, null);
    expect(markup.match(/pos-check-pick/g)).toHaveLength(1);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>(?:(?!aria-pressed).)*Cuenta <\/span>2/);
  });

  it('an equal split has no current check', () => {
    const markup = html(splitEqual(table(), 2, ana(3)), null);
    expect(markup).not.toContain('pos-check-pick');
    expect(markup).not.toContain('aria-pressed');
  });
});
