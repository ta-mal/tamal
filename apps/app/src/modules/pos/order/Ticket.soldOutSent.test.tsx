import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TicketRow } from './lines';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { SoldOutSentRow } from './SoldOutSentRow';
import { Ticket } from './Ticket';

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): a sent dish that ran
 * out before the kitchen finished it reads "Agotado: ofrece otra cosa" on its line, with
 * "Cambiar" (the menu opens to pick another dish) and "Quitar" (the void, by its own rules).
 */
const line = (id: string, name: string): OrderLine =>
  ({
    id,
    name,
    qty: '1',
    menu_item_id: `m-${id}`,
    created_at: '2026-12-28T12:00:00Z',
    sent_at: '2026-12-28T12:01:00Z',
    amounts: { gross: 9000, discount: 0, net: 9000, tax: 0 },
  }) as unknown as OrderLine;

const row = (l: OrderLine): TicketRow => ({ key: l.id, line: l, weight: false });

const html = (soldOutSent?: ReadonlySet<string>, handlers = true) =>
  renderToStaticMarkup(
    <Ticket
      order={
        {
          id: 'o1',
          status: 'open',
          lines: [],
          totals: { discount: 0, total: 11500, paid: 0, due: 11500, tax: 0, subtotal: 11500 },
        } as unknown as Order
      }
      rows={[row(line('a', 'Pozole')), row(line('b', 'Taco al pastor'))]}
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
      soldOutSent={soldOutSent}
      {...(handlers ? { onSwapSent: () => undefined, onDropSent: () => undefined } : {})}
    />,
  );

describe('a sent dish that ran out, on the order (#1903)', () => {
  it('reads "Agotado: ofrece otra cosa" with Cambiar and Quitar on that line only', () => {
    const markup = html(new Set(['a']));
    expect(markup.match(/data-testid="sold-out-sent"/g)).toHaveLength(1);
    expect(markup).toContain('Agotado: ofrece otra cosa');
    expect(markup).toContain('aria-label="Cambiar Pozole por otro platillo"');
    expect(markup).toContain('aria-label="Quitar Pozole de la cuenta"');
    expect(markup).not.toContain('Cambiar Taco al pastor');
    // The mark sits on the Pozole line, before the taco's.
    expect(markup.indexOf('sold-out-sent')).toBeLessThan(markup.indexOf('Taco al pastor'));
  });

  it('shows nothing when no sent dish ran out', () => {
    expect(html(new Set())).not.toContain('sold-out-sent');
    expect(html()).not.toContain('sold-out-sent');
  });

  // #1903 round 1: a dish several checks share has no one check for the new dish.
  it('a dish several checks share offers only Quitar', () => {
    const shared: OrderLine = { ...line('a', 'Pozole'), share_check_ids: ['c1', 'c2'] };
    const markup = renderToStaticMarkup(
      <SoldOutSentRow line={shared} onSwap={() => undefined} onDrop={() => undefined} />,
    );
    expect(markup).not.toContain('data-testid="swap-sent"');
    expect(markup).toContain('data-testid="drop-sent"');
  });

  it('keeps the words with no buttons for a person the screen gives no handlers', () => {
    const markup = html(new Set(['a']), false);
    expect(markup).toContain('Agotado: ofrece otra cosa');
    expect(markup).not.toContain('Cambiar Pozole por otro platillo');
  });
});
