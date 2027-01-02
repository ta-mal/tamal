import type { Order, PosStaff } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AGUA, ANA, GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, discountOrder, openOrder } from '../../../local/orderDocs';
import type { Authority } from '../../../pin/authority';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { linesOff } from './discount';
import { DiscountSheet } from './DiscountSheet';
import type { TicketRow } from './lines';
import { Ticket } from './Ticket';

/**
 * TM-2277 (waiter loop r155): "Solo comida" on the whole bill says the group's pesos before the
 * PIN and the foot says the group; one Descuento for several dishes says what all of them lose.
 */
const T = Date.parse('2027-01-01T18:00:00Z');
const ana = (offset: number): Actor => ({ by: ANA.id, deviceId: id(900), now: T + offset });
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };

/** A Gringa ($65.00), a taco ($25.00) and an agua ($30.00). */
function bill(): Order {
  const empty = openOrder({ location: LOCATION, folio: 'A-0001', table: null }, ana(0));
  const food = addLine(addLine(empty, { item: GRINGA }, ana(1)), { item: PASTOR }, ana(2));
  return computeOrder(addLine(food, { item: AGUA }, ana(3)));
}

const MARISOL: PosStaff = { ...ANA, id: id(301), display_name: 'Marisol' };
const authority = { priceApprovers: [MARISOL] } as unknown as Authority;
const reasons = [{ code: 'promo', label: 'Promoción' }];
const groupBase = (scope: 'food' | 'drinks' | null) =>
  scope === 'food' ? 9000 : scope === 'drinks' ? 3000 : 12000;

describe('"Solo comida" on the whole bill (TM-2277)', () => {
  it('the PIN sheet says the food’s pesos and what the bill would come to', () => {
    const markup = renderToStaticMarkup(
      <DiscountSheet
        dish={null}
        base={12000}
        baseOf={groupBase}
        canGive={false}
        initial={{ percent: '20', reasonCode: 'promo', scope: 'food' }}
        authority={authority}
        reasons={reasons}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('Solo comida');
    expect(markup).toContain('Solo bebidas');
    expect(markup).toContain(
      '20 % de la comida = $18.00 sobre lo pedido ahora · quedaría en $102.00',
    );
  });

  it('the foot names the group', () => {
    const given = discountOrder(
      bill(),
      { kind: 'percent', percent: '20', scope: 'food', reasonCode: 'promo' },
      ana(4),
    );
    const order = computeOrder(given);
    const markup = renderToStaticMarkup(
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
      />,
    );
    expect(markup).toContain('Descuento 20 % comida');
    expect(markup).toContain('data-testid="order-discount">−$18.00');
  });
});

describe('one Descuento for several dishes (TM-2277)', () => {
  it('says what all the ticked dishes lose together', () => {
    const lines = bill().lines ?? [];
    expect(linesOff(lines.slice(0, 2), { kind: 'percent', percent: '20' })).toBe(1800);
    expect(linesOff(lines.slice(0, 2), { kind: 'courtesy' })).toBe(9000);
  });

  it('offers the other dishes to tick on the dish’s own sheet', () => {
    const lines = bill().lines ?? [];
    const markup = renderToStaticMarkup(
      <DiscountSheet
        dish="Gringa"
        base={6500}
        others={lines.slice(1).map((l) => ({ id: l.id, name: l.name, line: l }))}
        canGive={false}
        authority={authority}
        reasons={reasons}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('También a');
    expect(markup).toContain('Taco al pastor');
    expect(markup).toContain('Agua de horchata');
  });
});
