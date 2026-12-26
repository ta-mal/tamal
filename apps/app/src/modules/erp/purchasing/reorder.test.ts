import { describe, expect, it } from 'vitest';
import { decimal, type Ingredient, type ReorderLine } from '@tamal/api-client';
import { costOf, orderLine, shareText, stepped, totalOf, amountText } from './reorder';

const ingredient = (base: 'g' | 'pza', packs: [string, string][] = []) =>
  ({
    base_unit: base,
    purchase_units: packs.map(([name, qty]) => ({ name, qty_base: decimal(qty) })),
  }) as Ingredient;

const line = (over: Partial<ReorderLine> = {}): ReorderLine => ({
  ingredient_id: 'i',
  name: 'Limón',
  on_hand: decimal('2'),
  min_qty: decimal('5'),
  max_qty: decimal('12'),
  suggested_qty: decimal('10'),
  last_unit_price: decimal('1.2345'),
  ...over,
});

const micro = (n: number) => BigInt(n) * 1_000_000n;

describe('the suggested order', () => {
  it('asks for what the server suggests, loose by pieces', () => {
    const got = orderLine(line(), ingredient('pza'));
    expect([got.qty, got.step, got.noMax]).toEqual([micro(10), micro(1), false]);
    expect(amountText(got, got.qty)).toBe('10 pza');
  });

  it('asks for whole packs: 7 needed with packs of 10 is 1 pack of 10', () => {
    const got = orderLine(
      line({
        suggested_qty: decimal('7'),
        suggested_purchase: { qty: decimal('1'), unit_name: 'caja' },
      }),
      ingredient('pza', [['caja', '10']]),
    );
    expect([got.qty, got.step]).toEqual([micro(10), micro(10)]);
    expect(amountText(got, got.qty)).toBe('1 caja');
    expect(amountText(got, got.qty * 2n)).toBe('2 cajas');
    expect(costOf(got, got.qty)).toBe(1235); // 10 x 1.2345, rounded once
  });

  it('moves by one pack or one step and never down to nothing', () => {
    const got = orderLine(line({ suggested_qty: decimal('1.5') }), ingredient('pza'));
    expect(got.qty).toBe(micro(2)); // whole pieces, as whole kilos: never 5.51 kg
    expect(stepped(got, got.qty, 1)).toBe(micro(3));
    expect(stepped(got, got.qty, -1)).toBe(micro(1));
    expect(stepped(got, 500_000n, -1)).toBe(500_000n);
    expect(orderLine(line({ suggested_qty: decimal('2500') }), ingredient('g')).step).toBe(
      micro(1000),
    );
    expect(orderLine(line({ suggested_qty: decimal('300') }), ingredient('g')).step).toBe(
      micro(100),
    );
  });

  it('offers a maximum only where there is none', () => {
    expect(orderLine(line({ max_qty: null }), ingredient('pza')).noMax).toBe(true);
    expect(orderLine(line({ max_qty: decimal('5') }), ingredient('pza')).noMax).toBe(false);
  });

  it('adds up what has a price and writes the message', () => {
    const limes = orderLine(
      line({ suggested_purchase: { qty: decimal('1'), unit_name: 'caja' } }),
      ingredient('pza', [['caja', '10']]),
    );
    const salt = orderLine(
      line({ name: 'Sal', suggested_qty: decimal('2500'), last_unit_price: null }),
      ingredient('g'),
    );
    const rows = [
      { line: limes, qty: limes.qty * 2n },
      { line: salt, qty: salt.qty },
    ];
    expect(totalOf(rows)).toBe(2469);
    expect(totalOf([{ line: salt, qty: salt.qty }])).toBeNull();
    expect(shareText('Hola, te hago un pedido para La Prueba:', rows)).toBe(
      'Hola, te hago un pedido para La Prueba:\n\n- 2 cajas de Limón (20 pza)\n- 3 kg de Sal\n\nGracias.',
    );
  });
});
