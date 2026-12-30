import { centavos, type MenuItem } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError } from './orderDocs';

/**
 * #1930 (proposed, "platillo-libre"): a dish that is not on the menu is rung as the location's
 * hidden `off_menu` item, with the name, the price, the count and the station the waiter chose.
 */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-28T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const fresh = () =>
  openOrder({ location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } }, ana());

const FUERA: MenuItem = {
  ...PASTOR,
  id: id(290),
  name: 'Fuera de menú',
  short_name: 'Fuera',
  price: centavos(100),
  open_price: true,
  off_menu: true,
  station_id: id(601),
};
const BARRA = id(602);
const approval = {
  authorizedBy: id(301),
  authorizationProof: 'A'.repeat(42) + 'A=',
  lineId: id(777),
};

const refused = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return undefined;
};

describe('a dish not on the menu (#1930)', () => {
  it('takes the typed name, price, count and station, and no short name', () => {
    const order = addLine(
      fresh(),
      { item: FUERA, name: '  Quesadillas de flor ', unitPrice: 9500, qty: 2, stationId: BARRA },
      ana(1),
    );
    const [line] = order.lines ?? [];
    expect(line).toMatchObject({
      menu_item_id: FUERA.id,
      name: 'Quesadillas de flor',
      short_name: null,
      price: 9500,
      qty: '2',
      station_id: BARRA,
    });
    expect(line?.price_approval ?? null).toBeNull();
    expect(order.totals.due).toBe(19000);
  });

  it("keeps the item's own station when none is chosen", () => {
    const order = addLine(fresh(), { item: FUERA, name: 'Sopa', unitPrice: 5000 }, ana(1));
    expect(order.lines?.[0]?.station_id).toBe(id(601));
  });

  it('needs a name', () => {
    expect(refused(() => addLine(fresh(), { item: FUERA, unitPrice: 5000 }, ana(1)))).toBe(
      'name_required',
    );
    expect(
      refused(() => addLine(fresh(), { item: FUERA, name: '   ', unitPrice: 5000 }, ana(1))),
    ).toBe('name_required');
  });

  it('keeps the 1 peso floor and whole counts', () => {
    expect(refused(() => addLine(fresh(), { item: FUERA, name: 'X', unitPrice: 99 }, ana(1)))).toBe(
      'price_too_low',
    );
    expect(
      refused(() =>
        addLine(fresh(), { item: FUERA, name: 'X', unitPrice: 5000, qty: 1.5 }, ana(1)),
      ),
    ).toBe('invalid');
  });

  it("sets the manager's approval only above the limit (default $300.00 a unit)", () => {
    const at = addLine(
      fresh(),
      { item: FUERA, name: 'Langosta', unitPrice: 30000, priceApproval: approval },
      ana(1),
    );
    expect(at.lines?.[0]?.price_approval ?? null).toBeNull();
    const above = addLine(
      fresh(),
      { item: FUERA, name: 'Langosta', unitPrice: 30001, priceApproval: approval },
      ana(1),
    );
    expect(above.lines?.[0]).toMatchObject({ id: id(777) });
    expect(above.lines?.[0]?.price_approval).toEqual({
      at: above.lines?.[0]?.created_at,
      authorized_by: id(301),
      authorization_proof: approval.authorizationProof,
    });
  });

  it("uses the location's own limit and asks the approval above it", () => {
    const cheap = { offMenuPinAbove: 10000 };
    expect(
      refused(() =>
        addLine(fresh(), { item: FUERA, name: 'Sopa', unitPrice: 10001, ...cheap }, ana(1)),
      ),
    ).toBe('price_needs_manager');
    expect(
      addLine(fresh(), { item: FUERA, name: 'Sopa', unitPrice: 10000, ...cheap }, ana(1)).lines,
    ).toHaveLength(1);
  });

  it('is never sold out: a dish not on the menu skips the availability check', () => {
    const marked = { ...FUERA, is_available: false };
    const order = addLine(fresh(), { item: marked, name: 'Sopa', unitPrice: 5000 }, ana(1));
    expect(order.lines).toHaveLength(1);
    const archived = { ...FUERA, is_active: false };
    expect(
      refused(() => addLine(fresh(), { item: archived, name: 'Sopa', unitPrice: 5000 }, ana(1))),
    ).toBe('item_archived'); // #2131: an archived dish is gone, not sold out
  });

  it('never joins another line, not even one of the same name and price', () => {
    const once = addLine(
      fresh(),
      { item: FUERA, name: 'Quesadillas', unitPrice: 9500, merge: true },
      ana(1),
    );
    const twice = addLine(
      once,
      { item: FUERA, name: 'Quesadillas', unitPrice: 9500, merge: true },
      ana(2),
    );
    expect(twice.lines?.filter((l) => l.superseded_by == null)).toHaveLength(2);
    expect(twice.lines?.every((l) => l.qty === '1')).toBe(true);
  });
});
