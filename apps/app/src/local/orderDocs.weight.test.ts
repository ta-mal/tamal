import { centavos, decimal, type MenuItem, type ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, replaceLine } from './orderDocs';

/**
 * Dishes sold by weight and at an open price (#720): the weight is a decimal string of kilos,
 * the open price whole centavos, the amount rounded half up once (contract section 4).
 */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const fresh = () =>
  openOrder({ location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } }, ana());

const ARRACHERA: MenuItem = {
  ...PASTOR,
  id: id(210),
  name: 'Arrachera por kilo',
  price: centavos(48000),
  sold_by_weight: true,
};
const PESCADO: MenuItem = { ...PASTOR, id: id(211), name: 'Pescado del día', open_price: true };
const PESCADO_KILO: MenuItem = { ...PESCADO, id: id(212), sold_by_weight: true };

const refused = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return undefined;
};

describe('a dish sold by weight', () => {
  it('keeps the weight in kilos to the gram and charges price per kilo times weight', () => {
    const order = addLine(fresh(), { item: ARRACHERA, weightKg: '0.35' }, ana(1));
    const [line] = order.lines ?? [];
    expect(line?.qty).toBe('0.350');
    expect(line?.price).toBe(48000);
    expect(line?.amounts.gross).toBe(16800);
    expect(order.totals.due).toBe(16800);
  });

  it('snapshots on the line that it was sold by weight, or that it was a count (#760)', () => {
    const kilo = addLine(fresh(), { item: ARRACHERA, weightKg: '2' }, ana(1));
    expect(kilo.lines?.[0]?.sold_by_weight).toBe(true);
    const count = addLine(fresh(), { item: PASTOR, qty: 2 }, ana(1));
    expect(count.lines?.[0]?.sold_by_weight).toBe(false);
  });

  it('keeps a whole number of kilos as a weight, not as a count', () => {
    const order = addLine(fresh(), { item: ARRACHERA, weightKg: '2' }, ana(1));
    expect(order.lines?.[0]?.qty).toBe('2.000');
  });

  it('rounds half up once, at the end', () => {
    const item = { ...ARRACHERA, price: centavos(4999) };
    // 4999 x 0.333 = 1664.667 centavos
    expect(addLine(fresh(), { item, weightKg: '0.333' }, ana(1)).totals.due).toBe(1665);
    // 3 x 0.001 kg at 1 centavo per kilo is 0.003 centavos: rounds to 0, not to 1 per step
    const cheap = { ...ARRACHERA, price: centavos(1) };
    expect(addLine(fresh(), { item: cheap, weightKg: '0.5' }, ana(1)).totals.due).toBe(1);
  });

  it.each([undefined, '', ' ', '0', '0.000', '-1', '1e2', '0.35kg', '0,35', '.5', '0.3501', 'NaN'])(
    'refuses the weight %j',
    (weightKg) => {
      const code = refused(() =>
        addLine(
          fresh(),
          { item: ARRACHERA, ...(weightKg === undefined ? {} : { weightKg }) },
          ana(1),
        ),
      );
      expect(code).toBe(weightKg === undefined ? 'weight_required' : 'weight_invalid');
    },
  );

  it('refuses a weight under a gram or over a tonne', () => {
    expect(refused(() => addLine(fresh(), { item: ARRACHERA, weightKg: '0.0004' }, ana(1)))).toBe(
      'weight_invalid',
    );
    expect(refused(() => addLine(fresh(), { item: ARRACHERA, weightKg: '1000.001' }, ana(1)))).toBe(
      'weight_invalid',
    );
    expect(addLine(fresh(), { item: ARRACHERA, weightKg: '1000' }, ana(1)).totals.due).toBe(
      48000000,
    );
  });

  it("refuses a weight under the dish's own minimum, and takes the minimum itself", () => {
    const item = { ...ARRACHERA, min_weight_kg: decimal('0.1') };
    expect(refused(() => addLine(fresh(), { item, weightKg: '0.099' }, ana(1)))).toBe(
      'weight_too_small',
    );
    expect(addLine(fresh(), { item, weightKg: '0.1' }, ana(1)).totals.due).toBe(4800);
  });

  it('is never merged with another tap of the same dish', () => {
    let order = addLine(fresh(), { item: ARRACHERA, weightKg: '1', merge: true }, ana(1));
    order = addLine(order, { item: ARRACHERA, weightKg: '1', merge: true }, ana(2));
    expect((order.lines ?? []).filter((l) => l.superseded_by == null)).toHaveLength(2);
    expect(order.totals.due).toBe(96000);
  });

  it('can be changed to another weight, which replaces the line', () => {
    const first = addLine(fresh(), { item: ARRACHERA, weightKg: '0.5' }, ana(1));
    const [line] = first.lines ?? [];
    const order = replaceLine(first, line?.id ?? '', { item: ARRACHERA, weightKg: '0.75' }, ana(2));
    expect(order.totals.due).toBe(36000);
    expect(order.lines?.find((l) => l.id === line?.id)?.superseded_by).not.toBeNull();
  });

  it('refuses a weight on a dish that is not sold by weight', () => {
    expect(refused(() => addLine(fresh(), { item: PASTOR, weightKg: '0.5' }, ana(1)))).toBe(
      'invalid',
    );
  });

  it('refuses a count for a dish sold by weight', () => {
    expect(refused(() => addLine(fresh(), { item: ARRACHERA, qty: 2 }, ana(1)))).toBe(
      'weight_required',
    );
  });
});

describe('a dish at an open price', () => {
  it('sells at the price the waiter typed, in whole centavos', () => {
    const order = addLine(fresh(), { item: PESCADO, unitPrice: 12550, qty: 2 }, ana(1));
    expect(order.lines?.[0]?.price).toBe(12550);
    expect(order.totals.due).toBe(25100);
  });

  it.each([undefined, 0, -100, 12.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'refuses the price %j',
    (unitPrice) => {
      const code = refused(() =>
        addLine(
          fresh(),
          { item: PESCADO, ...(unitPrice === undefined ? {} : { unitPrice }) },
          ana(1),
        ),
      );
      expect(code).toBe(unitPrice === undefined ? 'price_required' : 'price_invalid');
    },
  );

  it("refuses a price under the dish's own floor and takes it at the floor (#750)", () => {
    const item: MenuItem = { ...PESCADO, min_price: centavos(15000) };
    expect(refused(() => addLine(fresh(), { item, unitPrice: 14999 }, ana(1)))).toBe(
      'price_too_low',
    );
    expect(refused(() => addLine(fresh(), { item, unitPrice: 100 }, ana(1)))).toBe('price_too_low');
    const order = addLine(fresh(), { item, unitPrice: 15000, qty: 1 }, ana(1));
    expect(order.lines?.[0]?.price).toBe(15000);
    // The per-kilo dish: the floor is on the kilo's price, not on what the weight charges.
    const kilo: MenuItem = { ...PESCADO_KILO, min_price: centavos(30000) };
    expect(
      refused(() => addLine(fresh(), { item: kilo, unitPrice: 29999, weightKg: '1' }, ana(1))),
    ).toBe('price_too_low');
    expect(
      addLine(fresh(), { item: kilo, unitPrice: 30000, weightKg: '0.2' }, ana(1)).totals.due,
    ).toBe(6000);
  });

  it("takes a price under the dish's floor when a manager's approval comes with it (#750)", () => {
    const item: MenuItem = { ...PESCADO, min_price: centavos(15000) };
    const approval = {
      authorizedBy: id(301),
      authorizationProof: 'A'.repeat(42) + 'A=',
      lineId: id(777),
    };
    const order = addLine(fresh(), { item, unitPrice: 10000, priceApproval: approval }, ana(1));
    const [line] = order.lines ?? [];
    expect(line).toMatchObject({ id: id(777), price: 10000 });
    // One instant: the line's and the approval's, which the proof was made for.
    expect(line?.price_approval).toEqual({
      at: line?.created_at,
      authorized_by: id(301),
      authorization_proof: approval.authorizationProof,
    });
    // Still whole centavos above zero: an approval does not allow a free plate.
    expect(
      refused(() => addLine(fresh(), { item, unitPrice: 0, priceApproval: approval }, ana(1))),
    ).toBe('price_invalid');
    // A price at the floor carries no approval, and an approval never joins another line.
    const fair = addLine(fresh(), { item, unitPrice: 15000, priceApproval: approval }, ana(1));
    expect(fair.lines?.[0]?.price_approval ?? null).toBeNull();
    const twice = addLine(
      addLine(fresh(), { item, unitPrice: 10000, priceApproval: approval, merge: true }, ana(1)),
      {
        item,
        unitPrice: 10000,
        priceApproval: { ...approval, lineId: id(778) },
        merge: true,
      },
      ana(2),
    );
    expect(twice.lines?.filter((l) => l.superseded_by == null)).toHaveLength(2);
  });

  it('keeps the 1 peso plain floor when the dish has no floor of its own (#788)', () => {
    const cleared: MenuItem = { ...PESCADO, min_price: null };
    expect(() => addLine(fresh(), { item: cleared, unitPrice: 99 }, ana(1))).toThrow(PosError);
    expect(addLine(fresh(), { item: cleared, unitPrice: 100 }, ana(1)).lines?.[0]?.price).toBe(100);
  });

  describe("the line's whole charge, as the server checks it (#796)", () => {
    // A money-off option (an expired promo is archived, so this one is live): -$40.00.
    const PROMO: ModifierGroup = {
      id: id(620),
      name: 'Promo',
      min_select: 0,
      max_select: 1,
      version: 1,
      options: [{ id: id(621), name: 'Menos 40', price_delta: centavos(-4000) }],
    };
    const FISH: MenuItem = {
      ...PESCADO,
      min_price: centavos(15000),
      modifier_group_ids: [PROMO.id],
    };
    const approval = {
      authorizedBy: id(301),
      authorizationProof: 'A'.repeat(42) + 'A=',
      lineId: id(777),
    };
    const promo = [{ optionId: id(621) }];

    it('refuses a line that charges under 1 peso whatever its unit price is', () => {
      // 1 peso a unit with a 90 centavos money-off option: the unit price is fine, the line is 10 centavos.
      const off: ModifierGroup = {
        ...PROMO,
        options: [{ id: id(621), name: 'Menos 90 centavos', price_delta: centavos(-90) }],
      };
      const market: MenuItem = { ...PESCADO, modifier_group_ids: [PROMO.id] };
      expect(
        refused(() =>
          addLine(fresh(), { item: market, unitPrice: 100, groups: [off], options: promo }, ana(1)),
        ),
      ).toBe('charge_too_low');
      // A part of a kilo: 0.005 kg at 50 pesos a kilo is 25 centavos.
      expect(
        refused(() =>
          addLine(fresh(), { item: PESCADO_KILO, unitPrice: 5000, weightKg: '0.005' }, ana(1)),
        ),
      ).toBe('charge_too_low');
      expect(
        addLine(fresh(), { item: PESCADO_KILO, unitPrice: 5000, weightKg: '0.02' }, ana(1)).totals
          .due,
      ).toBe(100);
    });

    it('refuses a net unit price under the dish floor unless a manager approved it', () => {
      // 150 pesos with a -40 option nets 110: under the 150 floor.
      const base = { item: FISH, unitPrice: 15000, groups: [PROMO], options: promo };
      expect(refused(() => addLine(fresh(), base, ana(1)))).toBe('price_too_low');
      const order = addLine(fresh(), { ...base, priceApproval: approval }, ana(1));
      expect(order.lines?.[0]?.price_approval).toMatchObject({ authorized_by: id(301) });
      expect(order.lines?.[0]?.price).toBe(15000);
    });

    it('does not let an approval take a net price under 1 peso', () => {
      const deep: ModifierGroup = {
        ...PROMO,
        options: [{ id: id(621), name: 'Menos 149', price_delta: centavos(-14950) }],
      };
      expect(
        refused(() =>
          addLine(
            fresh(),
            {
              item: FISH,
              unitPrice: 15000,
              groups: [deep],
              options: promo,
              priceApproval: approval,
            },
            ana(1),
          ),
        ),
      ).toBe('charge_too_low');
    });
  });

  it('merges taps only at the same price', () => {
    let order = addLine(fresh(), { item: PESCADO, unitPrice: 9000, merge: true }, ana(1));
    order = addLine(order, { item: PESCADO, unitPrice: 9000, merge: true }, ana(2));
    order = addLine(order, { item: PESCADO, unitPrice: 9500, merge: true }, ana(3));
    const live = (order.lines ?? []).filter((l) => l.superseded_by == null);
    expect(live.map((l) => [l.qty, l.price])).toEqual([
      ['2', 9000],
      ['1', 9500],
    ]);
  });

  it('works by weight too: the typed price is per kilo', () => {
    const order = addLine(
      fresh(),
      { item: PESCADO_KILO, unitPrice: 32000, weightKg: '1.25' },
      ana(1),
    );
    expect(order.lines?.[0]).toMatchObject({ price: 32000, qty: '1.250' });
    expect(order.totals.due).toBe(40000);
  });

  it('is ignored for a dish that is not open price: the menu price stands', () => {
    const order = addLine(fresh(), { item: PASTOR, unitPrice: 1 }, ana(1));
    expect(order.lines?.[0]?.price).toBe(PASTOR.price);
  });
});
