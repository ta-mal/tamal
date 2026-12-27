import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TicketRow } from './lines';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

const line = (id: string, name: string, sentAt: string | null): OrderLine =>
  ({
    id,
    name,
    qty: '1',
    menu_item_id: `m-${id}`,
    created_at: '2026-12-26T12:00:00Z',
    sent_at: sentAt,
    amounts: { gross: 8500, discount: 0, net: 8500, tax: 0 },
  }) as unknown as OrderLine;

const row = (l: OrderLine): TicketRow => ({ key: l.id, line: l, weight: false });

// #1725 (skeptic review round 2): a combo sent to Cocina whose drink's ticket at Barra timed out
// is sent (`sent_at`) but still owes Barra its part: Enviar stays, naming 1 dish.
describe('Ticket with a combo part still owed (#1725)', () => {
  it('keeps "Enviar (1)" and never says everything was sent', () => {
    const markup = renderToStaticMarkup(
      <Ticket
        order={
          {
            id: 'o1',
            status: 'open',
            lines: [],
            totals: { discount: 0, total: 11900, paid: 0, due: 11900, tax: 0, subtotal: 11900 },
          } as unknown as Order
        }
        rows={[row(line('a', 'Menú infantil', '2026-12-26T12:01:00Z'))]}
        owed={1}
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
    expect(markup).toContain('Enviar (1)');
    expect(markup).not.toContain('Todo enviado');
  });
});

const html = (onRemake: ((l: OrderLine) => void) | undefined) =>
  renderToStaticMarkup(
    <Ticket
      order={
        {
          id: 'o1',
          status: 'open',
          lines: [],
          totals: { discount: 0, total: 8500, paid: 0, due: 8500, tax: 0, subtotal: 8500 },
        } as unknown as Order
      }
      rows={[
        row(line('a', 'Gringa de pastor', '2026-12-26T12:01:00Z')),
        row(line('b', 'Cerveza', null)),
      ]}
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
      {...(onRemake === undefined ? {} : { onRemake })}
    />,
  );

describe('Ticket "Rehacer" (#1597)', () => {
  it('shows it on a sent line only, before Descuento and Anular', () => {
    const markup = html(() => undefined);
    expect(markup).toContain('aria-label="Rehacer Gringa de pastor"');
    expect(markup).not.toContain('aria-label="Rehacer Cerveza"');
    expect(markup.indexOf('Rehacer Gringa')).toBeLessThan(markup.indexOf('Anular Gringa'));
  });

  it('has no button when the screen gives no handler', () => {
    expect(html(undefined)).not.toContain('Rehacer');
  });
});
