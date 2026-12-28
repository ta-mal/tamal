import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

const line = {
  id: 'a',
  name: 'Menú infantil',
  qty: '1',
  menu_item_id: 'm-a',
  created_at: '2026-12-26T12:00:00Z',
  sent_at: '2026-12-26T12:01:00Z',
  amounts: { gross: 8500, discount: 0, net: 8500, tax: 0 },
} as unknown as OrderLine;

function ticket(pending?: string | null) {
  return renderToStaticMarkup(
    <Ticket
      order={
        {
          id: 'o1',
          status: 'open',
          lines: [],
          totals: { discount: 0, total: 8500, paid: 0, due: 8500, tax: 0, subtotal: 8500 },
        } as unknown as Order
      }
      rows={[{ key: 'a', line, weight: false }]}
      pending={pending}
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
}

// TM-1895 (waiter loop r66): only this tablet holds the order, so it never says "Todo enviado".
describe('Ticket when the sent order is only on this tablet', () => {
  it('says what waits instead of "Todo enviado"', () => {
    const markup = ticket('Guardado, sin internet');
    expect(markup).toContain('Guardado, sin internet');
    expect(markup).not.toContain('Todo enviado');
  });

  it('still says "Todo enviado" when everything is up', () => {
    expect(ticket(null)).toContain('Todo enviado');
  });
});
