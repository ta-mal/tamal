import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, closeIfPaid, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { TipAfterSheet } from './TipAfterSheet';
import { onceAtATime, readTipAfter, tipFrom, type TipAfterForm } from './tipAfterForm';

/**
 * #2043 (proposed, waiter loop r106): the "Agregar propina" sheet of a $215.00 bill charged by
 * card with no tip: what was charged, chips of the BILL (10 % $21.50, 15 % $32.25, 20 % $43.00),
 * "Otra", the method preselected, and one button "Cobrar propina $32.25".
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const GRINGA_PASTOR = item(210, 'Gringa de pastor', 8500);
const CORONA = item(211, 'Cerveza Corona', 4500, { kind: 'drink' });

function closed215(method: 'card' | 'cash' = 'card'): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'C-0001', table: { id: id(402), label: '2' } },
    ana(),
  );
  let order = addLine(empty, { item: GRINGA_PASTOR, qty: 2 }, ana(1));
  order = addLine(order, { item: CORONA }, ana(2));
  const checkId = order.checks[0]?.id ?? '';
  const pay = { checkId, method, amount: 21500, tip: 0, tendered: 21500 };
  return closeIfPaid(addPayment(order, pay, ana(3), id(700)), ana(4));
}

const html = (order: Order, more: Partial<Parameters<typeof TipAfterSheet>[0]> = {}): string => {
  const payment = order.payments?.[0];
  if (payment === undefined) throw new Error('no payment');
  return renderToStaticMarkup(
    <TipAfterSheet
      order={order}
      payment={payment}
      presets={['10', '15', '20']}
      mayAllowBigTip={false}
      shiftOpen
      onCharge={() => Promise.resolve()}
      onClose={() => undefined}
      {...more}
    />,
  );
};

const form = (more: Partial<TipAfterForm> = {}): TipAfterForm => ({
  choice: '',
  otherText: '',
  method: 'card',
  ...more,
});

describe('the Agregar propina sheet (#2043)', () => {
  it('says what was charged and offers chips of the bill, with Otra', () => {
    const order = closed215();
    expect(order.totals.total).toBe(21500);
    const markup = html(order);
    expect(markup).toContain('Agregar propina');
    expect(markup).toContain('Tarjeta $215.00 · sin propina');
    expect(markup).toContain('Propina sobre la cuenta de $215.00');
    expect(markup).toMatch(/10%<small>\$21\.50<\/small>/);
    expect(markup).toMatch(/15%<small>\$32\.25<\/small>/);
    expect(markup).toMatch(/20%<small>\$43\.00<\/small>/);
    expect(markup).toContain('Otra');
    // nothing picked yet: the button says so and does nothing
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Elige la propina<\/button>/);
  });

  it('a chip picked: one button "Cobrar propina $32.25", the card preselected', () => {
    const markup = html(closed215(), { initial: { choice: '15' } });
    expect(markup).toContain('Cobrar propina $32.25');
    expect(markup).toMatch(/<input[^>]*checked=""[^>]*\/><span>Tarjeta<\/span>/);
    expect(markup).toContain('Cobra la propina primero en la terminal.');
  });

  it('a bill paid in cash starts on Efectivo', () => {
    const markup = html(closed215('cash'), { initial: { choice: '10' } });
    expect(markup).toMatch(/<input[^>]*checked=""[^>]*\/><span>Efectivo<\/span>/);
    expect(markup).toContain('Cobrar propina $21.50');
  });

  it('over 30 % without pos.discount: says to reopen, and charges nothing', () => {
    const markup = html(closed215(), { initial: { choice: 'other', otherText: '70' } });
    expect(markup).toContain('Una propina de más del 30 % necesita a un gerente');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Cobrar propina \$70\.00<\/button>/);
    const allowed = html(closed215(), {
      initial: { choice: 'other', otherText: '70' },
      mayAllowBigTip: true,
    });
    expect(allowed).not.toContain('necesita a un gerente');
  });

  it('no shift open on this tablet: says to open the drawer', () => {
    const markup = html(closed215(), { initial: { choice: '10' }, shiftOpen: false });
    expect(markup).toContain('Abre la caja para cobrar la propina.');
  });
});

describe('reading the sheet (#2043)', () => {
  it('a percent is of the bill, rounded half up once; Otra is typed in pesos', () => {
    expect(tipFrom(form({ choice: '10' }), 21500)).toBe(2150);
    expect(tipFrom(form({ choice: '15' }), 21500)).toBe(3225);
    expect(tipFrom(form({ choice: '15' }), 21510)).toBe(3227); // 3226.5 rounds up
    expect(tipFrom(form({ choice: 'other', otherText: '30' }), 21500)).toBe(3000);
    expect(tipFrom(form({ choice: 'other', otherText: '30.5' }), 21500)).toBe(3050);
    expect(tipFrom(form({ choice: 'other', otherText: 'treinta' }), 21500)).toBeNull();
    expect(tipFrom(form(), 21500)).toBeNull();
  });

  it('refuses over the bill and over 30 % before the command does', () => {
    const order = closed215();
    const checkId = order.checks[0]?.id ?? '';
    const read = (f: TipAfterForm, may = false) => readTipAfter(f, order, checkId, may, true);
    expect(read(form({ choice: '20' }))).toEqual({ ok: true, tip: 4300 });
    expect(read(form({ choice: 'other', otherText: '64.51' }))).toMatchObject({ problem: 'big' });
    expect(read(form({ choice: 'other', otherText: '64.51' }), true)).toEqual({
      ok: true,
      tip: 6451,
    });
    expect(read(form({ choice: 'other', otherText: '215.01' }), true)).toMatchObject({
      problem: 'over',
      room: 21500,
    });
  });

  it('one tap charges once: a second tap while saving is ignored', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(() => new Promise<void>((done) => (release = done)));
    const charge = onceAtATime(run);
    const first = charge();
    void charge();
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(1);
    const again = charge(); // and again once it ended
    release();
    await again;
    expect(run).toHaveBeenCalledTimes(2);
  });
});
