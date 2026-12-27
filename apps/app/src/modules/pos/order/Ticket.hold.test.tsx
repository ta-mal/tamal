import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TicketRow } from './lines';

// The staff list comes from the tablet's database: not what this test is about.
vi.mock('../../../local/useKitchen', () => ({ useKitchenStaff: () => new Map() }));
import { Ticket } from './Ticket';

/**
 * #1714 (proposed, recommended default "en-espera"): the Enviar button and the line marks read
 * the dishes "En espera" the order keeps: "Enviar (2) · 2 en espera" with new dishes, "Enviar en
 * espera (2)" with only held ones, and a single held dish keeps its mark.
 */
const line = (id: string, name: string, qty: string, sentAt: string | null): OrderLine =>
  ({
    id,
    name,
    qty,
    menu_item_id: `m-${id}`,
    created_at: '2026-12-26T12:00:00Z',
    sent_at: sentAt,
    amounts: { gross: 8500, discount: 0, net: 8500, tax: 0 },
  }) as unknown as OrderLine;

const row = (l: OrderLine): TicketRow => ({ key: l.id, line: l, weight: false });
const SENT = '2026-12-26T12:01:00Z';

const html = (rows: TicketRow[], held: string[]) =>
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
      rows={rows}
      error={null}
      onDismissError={() => undefined}
      sending={false}
      sendNote={null}
      onSend={() => undefined}
      held={new Set(held)}
      onToggleHold={() => undefined}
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

const sendButton = (markup: string) =>
  /class="[^"]*pos-send[^"]*"[^>]*>(.*?)<\/button>/.exec(markup);

describe('Ticket "En espera" (#1714)', () => {
  it('names new dishes and those on hold', () => {
    const markup = html(
      [row(line('a', 'Gringa', '2', null)), row(line('b', 'Tacos al pastor', '2', null))],
      ['b'],
    );
    expect(sendButton(markup)?.[1]).toContain('Enviar (2) · 2 en espera');
    expect(markup).toContain('data-testid="line-waiting"');
  });

  it('with only held dishes, the button sends them and is not disabled', () => {
    const markup = html(
      [
        row(line('a', 'Gringa', '2', SENT)),
        row(line('b', 'Tacos al pastor', '2', null)),
        row(line('c', 'Tacos de bistec', '2', null)),
      ],
      ['b', 'c'],
    );
    const button = sendButton(markup);
    expect(button?.[1]).toContain('Enviar en espera (4)');
    expect(button?.[0]).not.toContain('disabled');
  });

  it('a single held dish keeps its mark and its box', () => {
    const markup = html(
      [row(line('a', 'Gringa', '1', SENT)), row(line('b', 'Tacos al pastor', '2', null))],
      ['b'],
    );
    expect(markup).toContain('data-testid="line-waiting"');
    expect(markup).toContain('data-testid="hold-line"');
    expect(sendButton(markup)?.[1]).toContain('Enviar en espera (2)');
  });

  it('a single dish nobody held has no box', () => {
    const markup = html(
      [row(line('a', 'Gringa', '1', SENT)), row(line('b', 'Tacos al pastor', '2', null))],
      [],
    );
    expect(markup).not.toContain('data-testid="hold-line"');
    expect(markup).not.toContain('data-testid="line-waiting"');
    expect(sendButton(markup)?.[1]).toContain('Enviar (2)');
  });
});
