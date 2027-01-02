import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AGUA, ANA, GRINGA, id, LOCATION_ID } from '../../local/fixtures.testing';
import {
  type Actor,
  addLine,
  discountOrder,
  openOrder,
  recordBillShown,
  recordPrint,
  sendLines,
  voidLine,
} from '../../local/orderDocs';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { tableBillChanged, tableKitchenLive } from './floor/floor';
import { billRequested, kitchenLive, staleBill, stageOf } from './orders';
import type { TicketRow } from './order/lines';
import { Ticket } from './order/Ticket';

/**
 * TM-2303 (proposed, recommended default, blind loop r161): once a bill was shown or printed and
 * the total then changes, the order says the bill no longer holds and the table keeps "Cuenta
 * pedida", marked "cambió", until a new bill is shown.
 */
const T = Date.parse('2027-01-02T18:00:00Z');
const ana = (offset: number): Actor => ({ by: ANA.id, deviceId: id(900), now: T + offset });
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const MANAGER = id(301);
const PROOF = 'wXI8ZoK7JfwaeFwI6QiluHLVjt2yWmCg7plN7hHS0jw=';

/** A Gringa ($65.00) and an agua ($30.00), sent: the $95.00 bill. */
function sentTable(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '5' } },
    ana(0),
  );
  const two = addLine(addLine(empty, { item: GRINGA }, ana(1)), { item: AGUA }, ana(2));
  return computeOrder(
    sendLines(
      two,
      (two.lines ?? []).map((l) => l.id),
      null,
      ana(3),
    ),
  );
}

const shown = (order: Order, offset: number): Order =>
  computeOrder(recordBillShown(order, ana(offset)));
const NOW = T + 60_000;

describe('a bill shown and then changed (TM-2303)', () => {
  it('remembers the total it showed, on screen and on paper', () => {
    const order = sentTable();
    const onScreen = shown(order, 10).events?.find((e) => e.kind === 'precheck_printed');
    expect(onScreen?.data).toMatchObject({ on_screen: true, total: 9500 });
    const paper = recordPrint(order, 'bill', ana(11)).events?.find(
      (e) => e.kind === 'precheck_printed',
    );
    expect(paper?.data).toMatchObject({ ticket: 'precheck', total: 9500 });
  });

  it('is not stale right after it was shown', () => {
    const order = shown(sentTable(), 10);
    expect(staleBill(order)).toBeNull();
    expect(stageOf(order, NOW)).toBe('bill');
  });

  it('is stale after a dish is added and sent, and the table keeps "Cuenta pedida"', () => {
    const base = shown(sentTable(), 10);
    const more = computeOrder(addLine(base, { item: AGUA }, ana(20)));
    const sent = computeOrder(
      sendLines(
        more,
        (more.lines ?? []).filter((l) => l.sent_at == null).map((l) => l.id),
        null,
        ana(21),
      ),
    );
    expect(staleBill(sent)).toEqual({ shown: 9500, now: 12500 });
    expect(billRequested(sent)).toBe(true);
    expect(stageOf(sent, NOW)).toBe('bill');
    expect(tableBillChanged([sent])).toBe(true);
    expect(tableBillChanged([base])).toBe(false);
  });

  it('is stale after a void', () => {
    const base = shown(sentTable(), 10);
    const agua = (base.lines ?? []).find((l) => l.name === AGUA.name);
    const after = computeOrder(
      voidLine(
        base,
        agua?.id ?? '',
        {
          reasonCode: 'customer_changed_mind',
          wasPrepared: false,
          authorizedBy: MANAGER,
          authorizationProof: PROOF,
        },
        ana(20),
      ),
    );
    expect(staleBill(after)).toEqual({ shown: 9500, now: 6500 });
    expect(stageOf(after, NOW)).toBe('bill');
  });

  it('is stale after a discount', () => {
    const base = shown(sentTable(), 10);
    const after = computeOrder(
      discountOrder(
        base,
        {
          kind: 'percent',
          percent: '10',
          reasonCode: 'promo',
          authorizedBy: MANAGER,
          authorizationProof: PROOF,
        },
        ana(20),
      ),
    );
    expect(staleBill(after)).toEqual({ shown: 9500, now: 8550 });
    expect(tableBillChanged([after])).toBe(true);
  });

  it('is not stale when the total did not change', () => {
    const more = computeOrder(addLine(sentTable(), { item: AGUA }, ana(5)));
    const base = shown(more, 10);
    // Sending the dish changes who has it, not what the guest owes.
    const sent = computeOrder(
      sendLines(
        base,
        (base.lines ?? []).filter((l) => l.sent_at == null).map((l) => l.id),
        null,
        ana(20),
      ),
    );
    expect(sent.totals.total).toBe(base.totals.total);
    expect(staleBill(sent)).toBeNull();
    expect(tableBillChanged([sent])).toBe(false);
  });

  it('is cleared when a new bill is shown', () => {
    const base = shown(sentTable(), 10);
    const more = computeOrder(addLine(base, { item: AGUA }, ana(20)));
    expect(staleBill(more)).not.toBeNull();
    const again = shown(more, 30);
    expect(staleBill(again)).toBeNull();
    expect(tableBillChanged([again])).toBe(false);
    expect(stageOf(again, NOW)).toBe('bill');
  });

  it('leaves a bill an older tablet recorded (no total) as it was: a new dish reopens the table', () => {
    const order = sentTable();
    const old: Order = {
      ...order,
      events: [
        ...(order.events ?? []),
        {
          ...(shown(order, 10).events ?? []).find((e) => e.kind === 'precheck_printed'),
          data: { ticket: 'precheck' },
        } as NonNullable<Order['events']>[number],
      ],
    };
    const more = computeOrder(addLine(old, { item: AGUA }, ana(20)));
    expect(staleBill(more)).toBeNull();
    expect(stageOf(more, NOW)).toBe('open');
  });
});

describe('the kitchen side of a table whose bill changed (TM-2303, review round 1)', () => {
  it('counts a dish added after the bill, so its ready chip and unsent warning stay', () => {
    const base = shown(sentTable(), 10);
    expect(kitchenLive(base, NOW)).toBe(false);
    expect(tableKitchenLive([base], NOW)).toBe(false);
    const more = computeOrder(addLine(base, { item: AGUA }, ana(20)));
    expect(stageOf(more, NOW)).toBe('bill');
    expect(kitchenLive(more, NOW)).toBe(true);
    expect(tableKitchenLive([more], NOW)).toBe(true);
    // A new bill covers it: the food is out again.
    expect(tableKitchenLive([shown(more, 30)], NOW)).toBe(false);
  });

  it('records the total the paper showed when the order moved while it printed', () => {
    const order = sentTable();
    const event = recordPrint(order, 'bill', ana(11), undefined, 6500).events?.find(
      (e) => e.kind === 'precheck_printed',
    );
    expect(event?.data).toMatchObject({ total: 6500 });
    expect(staleBill(computeOrder(recordPrint(order, 'bill', ana(11), undefined, 6500)))).toEqual({
      shown: 6500,
      now: 9500,
    });
  });
});

describe('the order panel of a bill that no longer holds (TM-2303)', () => {
  const panel = (order: Order, onBill?: () => void) =>
    renderToStaticMarkup(
      <Ticket
        order={order}
        rows={(order.lines ?? []).map((l): TicketRow => ({ key: l.id, line: l, weight: false }))}
        error={null}
        onDismissError={() => undefined}
        sending={false}
        sendNote={null}
        onSend={() => undefined}
        onVoid={() => undefined}
        voided={[]}
        names={{}}
        reasons={{}}
        discountReasons={{}}
        onDiscount={() => undefined}
        onRemoveDiscount={() => undefined}
        onStep={() => undefined}
        onEdit={() => undefined}
        onRemove={() => undefined}
        {...(onBill === undefined ? {} : { onBill })}
      />,
    );

  it('says the old and the new total and offers "Enseñar de nuevo"', () => {
    const base = shown(sentTable(), 10);
    const more = computeOrder(addLine(base, { item: AGUA }, ana(20)));
    const markup = panel(more, () => undefined);
    expect(markup).toContain('La cuenta de $95.00 ya no vale: ahora $125.00');
    expect(markup).toContain('Enseñar de nuevo');
  });

  it('says nothing while the bill holds', () => {
    const markup = panel(shown(sentTable(), 10), () => undefined);
    expect(markup).not.toContain('ya no vale');
    expect(markup).not.toContain('Enseñar de nuevo');
  });
});
