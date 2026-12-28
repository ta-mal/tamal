import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { appOfOrder, firstForm, pickApp } from './appPay';
import { readDraft, switchMethod } from './draft';

/**
 * #1888 (proposed, recommended default, waiter loop r64): Cobrar on an order named for a
 * delivery app opens on that app, a non-cash payment ("Otro" with the app's name), so the
 * cashier only taps "Cobrar $X". Any other order still opens on Efectivo.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-28T18:00:00Z');
const beto: Actor = { by: id(300), deviceId: id(900), now: T };

function counter(name: string | null, channel: 'counter' | 'takeout' = 'counter') {
  const order = openOrder(
    { location: LOCATION, folio: 'A-0001', table: null, channel, name },
    beto,
  );
  return addLine(order, { item: PASTOR }, { ...beto, now: T + 1 });
}

describe('Cobrar on a delivery-app order (#1888)', () => {
  it('opens on the app, with the order name as what it is, and charges it as Otro', () => {
    const order = counter('Rappi 4821');
    expect(appOfOrder(order)).toBe('Rappi');
    const form = firstForm(order, 2500);
    expect(form).toMatchObject({
      method: 'other',
      app: 'Rappi',
      reference: 'Rappi 4821',
      amountText: '25.00',
    });
    expect(readDraft(form, { due: 2500, total: 2500 })).toMatchObject({
      ok: true,
      input: { method: 'other', amount: 2500, tip: 0, reference: 'Rappi 4821' },
    });
  });

  it('a take-out named only "Uber Eats" opens on Uber Eats too', () => {
    const form = firstForm(counter('Uber Eats', 'takeout'), 2500);
    expect(form).toMatchObject({ method: 'other', app: 'Uber Eats', reference: 'Uber Eats' });
  });

  it('a name the Otro field would refuse falls back to the app alone', () => {
    const form = firstForm(counter('Rappi #4821 (Juan)'), 2500);
    expect(form).toMatchObject({ method: 'other', app: 'Rappi', reference: 'Rappi' });
  });

  it('any other order opens on Efectivo, as before', () => {
    expect(firstForm(counter('Ana'), 2500)).toMatchObject({ method: 'cash', reference: '' });
    expect(firstForm(counter(null), 2500).method).toBe('cash');
    const atTable = openOrder(
      { location: LOCATION, folio: 'A-0002', table: { id: id(401), label: '4' } },
      beto,
    );
    expect(appOfOrder({ ...atTable, name: 'Rappi' })).toBeNull();
  });

  it('the guest pays cash after all: Efectivo leaves the app behind', () => {
    const cash = switchMethod(firstForm(counter('Rappi 4821'), 2500), 'cash');
    expect(cash).toMatchObject({ method: 'cash', reference: '' });
    expect(cash.app).toBeUndefined();
    expect(readDraft(cash, { due: 2500, total: 2500 })).toMatchObject({
      ok: true,
      input: { method: 'cash', amount: 2500 },
    });
  });

  it('Otro from the app asks what it is again; the app chip brings it back', () => {
    const app = firstForm(counter('Rappi 4821'), 2500);
    const other = switchMethod(app, 'other');
    expect(other).toMatchObject({ method: 'other', reference: '' });
    expect(other.app).toBeUndefined();
    expect(pickApp(other, 'Rappi', 'Rappi 4821')).toMatchObject({
      method: 'other',
      app: 'Rappi',
      reference: 'Rappi 4821',
    });
  });
});
