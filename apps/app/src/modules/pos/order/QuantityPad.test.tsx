import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { padCount, padType } from './GuestPad';
import { QUANTITY_MAX, QuantityPad } from './QuantityPad';

vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

/**
 * TM-2344 (proposed, recommended default, waiter loop r177): the number on an unsent line's
 * stepper, and the dish sheet's "Cantidad", open the number pad of the guests: 12 Coronas are
 * the number, 1, 2, OK. The pad tops out where the stepper does (9999).
 */
const typed = (keys: string, max: number): string =>
  Array.from(keys).reduce((now, key) => padType(now, key, max), '');

describe('the quantity pad (TM-2344)', () => {
  it('tops out at the stepper\u2019s maximum, 9999, four digits', () => {
    expect(QUANTITY_MAX).toBe(9999);
    expect(typed('12', QUANTITY_MAX)).toBe('12');
    expect(typed('12345', QUANTITY_MAX)).toBe('1234');
    expect(padCount('9999', QUANTITY_MAX)).toBe(9999);
    expect(padCount('10000', QUANTITY_MAX)).toBeNull();
  });

  it('never gives 0: OK stays off', () => {
    expect(typed('0', QUANTITY_MAX)).toBe('');
    expect(padCount('0', QUANTITY_MAX)).toBeNull();
    expect(padCount('', QUANTITY_MAX)).toBeNull();
  });

  it('keeps the guests pad as it was: two digits, 99', () => {
    expect(typed('123', 99)).toBe('12');
    expect(padCount('100', 99)).toBeNull();
    expect(padCount('99')).toBe(99);
  });

  it('is a sheet titled "Cantidad" with digits, Borrar and OK', () => {
    const html = renderToStaticMarkup(
      <QuantityPad onOk={() => undefined} onClose={() => undefined} />,
    );
    expect(html).toContain('Cantidad');
    expect(html).not.toContain('¿Cuántos?');
    expect(html).toContain('Borrar');
    expect(html).toContain('OK');
  });
});

const line = (id: string, sentAt: string | null): OrderLine =>
  ({
    id,
    name: 'Cerveza Corona',
    qty: '1',
    menu_item_id: `m-${id}`,
    created_at: '2026-12-26T12:00:00Z',
    sent_at: sentAt,
    amounts: { gross: 4500, discount: 0, net: 4500, tax: 0 },
  }) as unknown as OrderLine;

const ticket = (l: OrderLine) =>
  renderToStaticMarkup(
    <Ticket
      order={
        {
          id: 'o1',
          status: 'open',
          lines: [],
          totals: { discount: 0, total: 4500, paid: 0, due: 4500, tax: 0, subtotal: 4500 },
        } as unknown as Order
      }
      rows={[{ key: l.id, line: l, weight: false }]}
      error={null}
      onDismissError={() => undefined}
      sending={false}
      sendNote={null}
      onSend={() => undefined}
      held={new Set()}
      onToggleHold={() => undefined}
      onVoid={() => undefined}
      voided={[]}
      names={{}}
      reasons={{}}
      discountReasons={{}}
      onDiscount={() => undefined}
      onRemoveDiscount={() => undefined}
      onStep={() => undefined}
      onSetQty={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
    />,
  );

describe('the number on a line\u2019s stepper (TM-2344)', () => {
  it('is a button on an unsent line, and the minus and plus stay', () => {
    const html = ticket(line('a', null));
    expect(html).toMatch(/<button[^>]*aria-label="Escribir la cantidad de Cerveza Corona"[^>]*>/u);
    expect(html).toContain('Quitar uno de Cerveza Corona');
    expect(html).toContain('Agregar uno de Cerveza Corona');
  });

  it('is no button on a sent line: changing it goes through the void flow', () => {
    const html = ticket(line('b', '2026-12-26T12:01:00Z'));
    expect(html).not.toContain('Escribir la cantidad');
  });
});
