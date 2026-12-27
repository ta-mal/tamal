import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isWeightLine, pieces, platesIn, type TicketRow } from '../order/lines';
import { OrderFacts } from './TableTile';

/**
 * #1726 (proposed, recommended default "contar-platos"): the tile counts "sin enviar" and
 * "en espera" in plates (the sum of quantities), like the Enviar button and "listos".
 */
const line = (id: string, qty: string, held: boolean, extra: Partial<OrderLine> = {}): OrderLine =>
  ({
    id,
    qty,
    held,
    sent_at: null,
    void: null,
    superseded_by: null,
    ...extra,
  }) as unknown as OrderLine;

const facts = (lines: OrderLine[]) =>
  renderToStaticMarkup(
    <>{OrderFacts({ order: { lines, table_id: 't1' } as unknown as Order, who: 'Ana' })}</>,
  );

const buttonCount = (lines: OrderLine[]) =>
  pieces(
    lines.map((l) => ({
      line: l,
      weight: l.sold_by_weight === true || l.qty.includes('.'),
    })) as unknown as TicketRow[],
  );

describe('the tile counts plates, not lines (#1726)', () => {
  it('"3 × Taco" held reads 3 en espera, the same as the button', () => {
    const lines = [line('a', '3', true)];
    expect(facts(lines)).toContain('3 en espera');
    expect(buttonCount(lines)).toBe(3);
  });

  it('"3 × Taco" not sent reads 3 sin enviar', () => {
    expect(facts([line('a', '3', false)])).toContain('3 sin enviar');
  });

  it('adds the quantities of several lines', () => {
    const markup = facts([line('a', '2', false), line('b', '3', false), line('c', '4', true)]);
    expect(markup).toContain('5 sin enviar');
    expect(markup).toContain('4 en espera');
  });

  it('counts exactly what the Enviar button counts, line by line', () => {
    const cases: [string, Partial<OrderLine>][] = [
      ['3', {}],
      ['3', { sold_by_weight: false }],
      ['3', { sold_by_weight: true }],
      ['3.000', {}],
      ['3.000', { sold_by_weight: false }],
      ['0.500', {}],
      ['0.500', { sold_by_weight: true }],
      ['0', {}],
      ['12', {}],
    ];
    for (const [qty, extra] of cases) {
      const one = line('a', qty, false, extra);
      const row = [{ line: one, weight: isWeightLine(one) }] as unknown as TicketRow[];
      expect(platesIn([one]), `${qty} ${JSON.stringify(extra)}`).toBe(pieces(row));
    }
  });

  it('a dish by weight counts as one plate, however many kilos', () => {
    const lines = [
      line('a', '0.500', false, { sold_by_weight: true }),
      line('b', '2', true, { sold_by_weight: true }),
    ];
    const markup = facts(lines);
    expect(markup).toContain('1 sin enviar');
    expect(markup).toContain('1 en espera');
    expect(buttonCount(lines)).toBe(2);
  });
});
