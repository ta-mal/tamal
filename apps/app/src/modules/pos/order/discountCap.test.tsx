import { centavos, type Order, type PosStaff } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AGUA, ANA, GRINGA, id, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, discountOrder, openOrder } from '../../../local/orderDocs';
import type { Authority } from '../../../pin/authority';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { DiscountSheet } from './DiscountSheet';
import type { TicketRow } from './lines';
import { Ticket } from './Ticket';

/**
 * TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118): the manager's PIN
 * sheet says the pesos of a whole-bill percent on the bill as it is now, and once a dish is added
 * the foot says "Descuento hasta $32.50 · Pedir PIN para ampliar".
 */
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset: number): Actor => ({ by: ANA.id, deviceId: id(900), now: T + offset });
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };

/** A Gringa ($65.00), 50 % with Marisol's PIN, then an agua ($30.00). */
function bill(): Order {
  const empty = openOrder({ location: LOCATION, folio: 'A-0001', table: null }, ana(0));
  const gringa = addLine(empty, { item: GRINGA }, ana(1));
  const off = discountOrder(
    gringa,
    {
      kind: 'percent',
      percent: '50',
      reasonCode: 'promo',
      authorizedBy: id(301),
      authorizationProof: 'proof',
    },
    ana(2),
  );
  return computeOrder(addLine(off, { item: AGUA }, ana(3)));
}

const foot = (order: Order, onWidenDiscount?: () => void) =>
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
      {...(onWidenDiscount === undefined ? {} : { onWidenDiscount })}
      onStep={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );

const MARISOL: PosStaff = { ...ANA, id: id(301), display_name: 'Marisol' };
const authority = { priceApprovers: [MARISOL] } as unknown as Authority;

describe('a whole-bill percent held at the pesos a manager allowed (TM-2111)', () => {
  it('stays at $32.50 after the agua, in pesos in the foot', () => {
    const order = bill();
    expect(order.discount?.cap).toBe(3250);
    expect(order.totals).toMatchObject({ gross: 9500, discount: 3250, total: 6250 });
    const markup = foot(order, () => undefined);
    expect(markup).toContain('data-testid="order-discount">−$32.50');
    expect(markup).toContain('Descuento hasta $32.50');
    expect(markup).toContain('Pedir PIN para ampliar');
  });

  it('a person who may not sell sees the cap but no button', () => {
    const markup = foot(bill());
    expect(markup).toContain('Descuento hasta $32.50');
    expect(markup).not.toContain('Pedir PIN para ampliar');
  });

  it('says nothing about a cap while the discount is under it', () => {
    const held = bill();
    if (held.discount == null) throw new Error('no discount');
    const order = computeOrder({ ...held, discount: { ...held.discount, cap: centavos(4750) } });
    expect(foot(order, () => undefined)).not.toContain('Pedir PIN para ampliar');
  });

  it('the manager’s PIN sheet shows the pesos on the bill as it is now', () => {
    const markup = renderToStaticMarkup(
      <DiscountSheet
        dish={null}
        base={9500}
        canGive={false}
        initial={{ percent: '50', reasonCode: 'promo' }}
        authority={authority}
        reasons={[{ code: 'promo', label: 'Promoción' }]}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('50 % = $47.50 sobre lo pedido ahora · quedaría en $47.50');
  });

  it('a person who may discount sees the plain preview: theirs is not capped', () => {
    const markup = renderToStaticMarkup(
      <DiscountSheet
        dish={null}
        base={9500}
        canGive
        initial={{ percent: '50', reasonCode: 'promo' }}
        authority={authority}
        reasons={[{ code: 'promo', label: 'Promoción' }]}
        onConfirm={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('Descuento $47.50 · quedaría en $47.50');
    expect(markup).not.toContain('sobre lo pedido ahora');
  });
});
