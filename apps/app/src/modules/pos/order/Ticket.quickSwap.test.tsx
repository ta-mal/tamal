import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

const sent = (id: string, name: string): OrderLine =>
  ({
    id,
    name,
    qty: '1',
    menu_item_id: `m-${id}`,
    created_at: '2026-12-26T12:00:00Z',
    sent_at: '2026-12-26T12:01:00Z',
    amounts: { gross: 8500, discount: 0, net: 8500, tax: 0 },
  }) as unknown as OrderLine;

const html = (
  quickSwap: { can: (l: OrderLine) => boolean; onSwap: (l: OrderLine) => void } | undefined,
) =>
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
        { key: 'a', line: sent('a', 'Cerveza Victoria'), weight: false },
        { key: 'b', line: sent('b', 'Gringa'), weight: false },
      ]}
      error={null}
      onDismissError={() => undefined}
      sending={false}
      sendNote={null}
      onSend={() => undefined}
      onVoid={() => undefined}
      voided={[]}
      names={{ w1: 'Ana' }}
      reasons={{ wrong_item: 'Se capturó mal' }}
      discountReasons={{}}
      onDiscount={() => undefined}
      onRemoveDiscount={() => undefined}
      onStep={() => undefined}
      onEdit={() => undefined}
      onRemove={() => undefined}
      onRemake={() => undefined}
      {...(quickSwap === undefined ? {} : { quickSwap })}
    />,
  );

describe('"Cambiar por otro" on a fresh sent line (#2049)', () => {
  it('shows only on the lines where the rule holds, first in the action row', () => {
    const markup = html({ can: (l) => l.id === 'a', onSwap: () => undefined });
    expect(markup.match(/data-testid="quick-swap"/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="Cambiar Cerveza Victoria por otro"');
    expect(markup.indexOf('quick-swap')).toBeLessThan(markup.indexOf('Rehacer'));
  });

  it('is not there when the screen gives no rule', () => {
    expect(html(undefined)).not.toContain('quick-swap');
  });
});
